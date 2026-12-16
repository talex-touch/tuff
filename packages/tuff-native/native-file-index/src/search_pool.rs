use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

struct JobPacket {
    func: *const (),
    call: unsafe fn(*const (), usize),
    num_tasks: usize,
    next_task: AtomicUsize,
    cancelled: AtomicBool,
    /// Optional borrowed cooperative cancel flag valid for the duration of `ScopeGuard`.
    external_cancel: *const AtomicBool,
    /// Number of worker threads currently executing a task from this packet.
    /// Incremented while holding `PoolState` lock so `ScopeGuard::drop` can wait
    /// deterministically for zero active workers after removing the packet from the queue.
    active_claims: AtomicUsize,
    done_lock: Mutex<()>,
    done_cvar: Condvar,
}

impl JobPacket {
    #[inline]
    fn is_cancelled(&self) -> bool {
        if self.cancelled.load(AtomicOrdering::Acquire) {
            return true;
        }
        if !self.external_cancel.is_null() {
            // SAFETY: `external_cancel` borrows the caller's `&AtomicBool` and `ScopeGuard::drop`
            // removes the packet and waits for `active_claims == 0` before returning to the caller.
            return unsafe { (*self.external_cancel).load(AtomicOrdering::Acquire) };
        }
        false
    }
}

unsafe impl Send for JobPacket {}
unsafe impl Sync for JobPacket {}

struct PoolState {
    jobs: VecDeque<Arc<JobPacket>>,
    shutdown: bool,
}

/// Persistent concurrent multi-job worker pool for parallel arena/vector search chunks.
/// Unlike a single-flight lock, multiple concurrent searches enqueue their work packets
/// simultaneously and share pool workers fairly without degrading to single-threaded scans.
pub(crate) struct SearchPool {
    shared: Mutex<PoolState>,
    wake_cvar: Condvar,
    worker_count: AtomicUsize,
}

impl SearchPool {
    fn new() -> Self {
        Self {
            shared: Mutex::new(PoolState {
                jobs: VecDeque::with_capacity(8),
                shutdown: false,
            }),
            wake_cvar: Condvar::new(),
            worker_count: AtomicUsize::new(0),
        }
    }

    pub(crate) fn init_global() -> &'static SearchPool {
        static POOL: OnceLock<SearchPool> = OnceLock::new();
        static WORKERS_STARTED: OnceLock<()> = OnceLock::new();
        let pool = POOL.get_or_init(SearchPool::new);
        WORKERS_STARTED.get_or_init(|| {
            let total = std::thread::available_parallelism()
                .map(|n| n.get().clamp(2, 6))
                .unwrap_or(2);
            let desired = total.saturating_sub(1);
            let mut spawned = 0usize;
            for _ in 0..desired {
                if std::thread::Builder::new()
                    .name("tuff-arena-search".into())
                    .spawn(move || pool_worker_loop(pool))
                    .is_ok()
                {
                    spawned += 1;
                }
            }
            pool.worker_count.store(spawned, AtomicOrdering::Release);
        });
        pool
    }

    /// Executes `task_fn(chunk_idx)` across `0..num_tasks` using persistent workers + caller.
    /// Concurrent callers share the worker pool cleanly without single-flight serialization.
    #[allow(dead_code)]
    pub(crate) fn scope_chunks<F>(&self, num_tasks: usize, task_fn: &F)
    where
        F: Fn(usize) + Sync,
    {
        self.scope_chunks_cancellable(num_tasks, None, task_fn);
    }

    /// Executes `task_fn(chunk_idx)` across `0..num_tasks` with cooperative `AtomicBool`
    /// cancellation so aborted searches immediately stop claiming new chunks across all workers.
    pub(crate) fn scope_chunks_cancellable<F>(
        &self,
        num_tasks: usize,
        cancel: Option<&AtomicBool>,
        task_fn: &F,
    ) where
        F: Fn(usize) + Sync,
    {
        if cancel.is_some_and(|flag| flag.load(AtomicOrdering::Acquire)) {
            return;
        }
        let workers = self.worker_count.load(AtomicOrdering::Acquire);
        if workers == 0 || num_tasks <= 1 {
            for i in 0..num_tasks {
                if cancel.is_some_and(|flag| flag.load(AtomicOrdering::Acquire)) {
                    break;
                }
                task_fn(i);
            }
            return;
        }

        unsafe fn trampoline<F: Fn(usize) + Sync>(ptr: *const (), task_idx: usize) {
            let f = unsafe { &*(ptr as *const F) };
            f(task_idx);
        }

        let external_cancel = cancel
            .map(|flag| flag as *const AtomicBool)
            .unwrap_or(std::ptr::null());

        let packet = Arc::new(JobPacket {
            func: (task_fn as *const F).cast::<()>(),
            call: trampoline::<F>,
            num_tasks,
            next_task: AtomicUsize::new(0),
            cancelled: AtomicBool::new(false),
            external_cancel,
            active_claims: AtomicUsize::new(0),
            done_lock: Mutex::new(()),
            done_cvar: Condvar::new(),
        });

        struct ScopeGuard<'a> {
            pool: &'a SearchPool,
            packet: Arc<JobPacket>,
        }

        impl Drop for ScopeGuard<'_> {
            fn drop(&mut self) {
                if std::thread::panicking() {
                    self.packet.cancelled.store(true, AtomicOrdering::Release);
                }
                // Remove from shared queue FIRST so no new worker can ever claim this packet again.
                {
                    let mut state = self.pool.shared.lock().unwrap_or_else(|e| e.into_inner());
                    state.jobs.retain(|j| !Arc::ptr_eq(j, &self.packet));
                }
                // Wait until every worker that already claimed a task from this packet finishes.
                let mut done = self
                    .packet
                    .done_lock
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                while self.packet.active_claims.load(AtomicOrdering::Acquire) > 0 {
                    done = self
                        .packet
                        .done_cvar
                        .wait(done)
                        .unwrap_or_else(|e| e.into_inner());
                }
            }
        }

        {
            let mut state = self.shared.lock().unwrap_or_else(|e| e.into_inner());
            state.jobs.push_back(Arc::clone(&packet));
            self.wake_cvar.notify_all();
        }

        let _guard = ScopeGuard {
            pool: self,
            packet: Arc::clone(&packet),
        };

        // Caller participates directly alongside pool workers until all chunks are claimed.
        loop {
            if packet.is_cancelled() {
                break;
            }
            let task_idx = packet.next_task.fetch_add(1, AtomicOrdering::AcqRel);
            if task_idx >= packet.num_tasks {
                break;
            }
            unsafe {
                (packet.call)(packet.func, task_idx);
            }
        }
    }
}

/// Attempts to pop a single `(JobPacket, task_idx)` from `state.jobs` in round-robin order
/// so concurrent queries share worker threads fairly.
fn claim_next_work(state: &mut PoolState) -> Option<(Arc<JobPacket>, usize)> {
    let mut attempts = state.jobs.len();
    while attempts > 0 {
        attempts -= 1;
        let job = state.jobs.pop_front()?;
        if job.is_cancelled() {
            continue;
        }
        let task_idx = job.next_task.fetch_add(1, AtomicOrdering::AcqRel);
        if task_idx < job.num_tasks {
            // Increment active_claims WHILE STILL HOLDING `PoolState` lock so `ScopeGuard::drop`
            // cannot observe 0 claims after removing `job` from `state.jobs`.
            job.active_claims.fetch_add(1, AtomicOrdering::AcqRel);
            if task_idx + 1 < job.num_tasks {
                // Rotate to back so concurrent jobs interleave fairly across workers.
                state.jobs.push_back(Arc::clone(&job));
            }
            return Some((job, task_idx));
        }
    }
    None
}

fn pool_worker_loop(pool: &'static SearchPool) {
    loop {
        let (job, task_idx) = {
            let mut state = pool.shared.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if let Some(work) = claim_next_work(&mut state) {
                    break work;
                }
                if state.shutdown {
                    return;
                }
                state = pool
                    .wake_cvar
                    .wait(state)
                    .unwrap_or_else(|e| e.into_inner());
            }
        };

        // SAFETY: `ScopeGuard` blocks caller return until `active_claims` reaches 0.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
            (job.call)(job.func, task_idx);
        }));

        if job.active_claims.fetch_sub(1, AtomicOrdering::AcqRel) == 1 {
            let _done = job.done_lock.lock().unwrap_or_else(|e| e.into_inner());
            job.done_cvar.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spawn_test_pool(workers: usize) -> (&'static SearchPool, Vec<std::thread::JoinHandle<()>>) {
        let pool: &'static SearchPool = Box::leak(Box::new(SearchPool::new()));
        let mut handles = Vec::with_capacity(workers);
        for i in 0..workers {
            handles.push(
                std::thread::Builder::new()
                    .name(format!("tuff-arena-search-test-{i}"))
                    .spawn(move || pool_worker_loop(pool))
                    .expect("spawn test worker"),
            );
        }
        pool.worker_count.store(workers, AtomicOrdering::Release);
        (pool, handles)
    }

    fn shutdown_test_pool(pool: &'static SearchPool, handles: Vec<std::thread::JoinHandle<()>>) {
        {
            let mut state = pool.shared.lock().unwrap_or_else(|e| e.into_inner());
            state.shutdown = true;
            pool.wake_cvar.notify_all();
        }
        for h in handles {
            h.join().expect("join test worker");
        }
    }

    #[test]
    fn executes_all_chunks_exactly_once_across_calls() {
        let pool = SearchPool::init_global();
        let visited = (0..8).map(|_| AtomicUsize::new(0)).collect::<Vec<_>>();
        pool.scope_chunks(8, &|idx| {
            visited[idx].fetch_add(1, AtomicOrdering::SeqCst);
        });
        for slot in &visited {
            assert_eq!(slot.load(AtomicOrdering::SeqCst), 1);
        }
    }

    #[test]
    fn dispatches_concurrent_searches_in_parallel_without_single_flight_degradation() {
        // 2 pool workers + 2 concurrent callers = 4 threads.
        // Each concurrent search launches 2 chunks that synchronize on a 4-party barrier:
        // this can ONLY complete if BOTH searches dispatch chunks onto pool workers simultaneously!
        let (pool, handles) = spawn_test_pool(2);
        let barrier = Arc::new(std::sync::Barrier::new(4));
        let worker_hits_a = Arc::new(AtomicUsize::new(0));
        let worker_hits_b = Arc::new(AtomicUsize::new(0));

        let b1 = Arc::clone(&barrier);
        let h1 = Arc::clone(&worker_hits_a);
        let t1 = std::thread::spawn(move || {
            let caller_tid = std::thread::current().id();
            let visited = [AtomicUsize::new(0), AtomicUsize::new(0)];
            pool.scope_chunks(2, &|idx| {
                visited[idx].fetch_add(1, AtomicOrdering::SeqCst);
                if std::thread::current().id() != caller_tid {
                    h1.fetch_add(1, AtomicOrdering::SeqCst);
                }
                b1.wait();
            });
            assert_eq!(visited[0].load(AtomicOrdering::SeqCst), 1);
            assert_eq!(visited[1].load(AtomicOrdering::SeqCst), 1);
        });

        let b2 = Arc::clone(&barrier);
        let h2 = Arc::clone(&worker_hits_b);
        let t2 = std::thread::spawn(move || {
            let caller_tid = std::thread::current().id();
            let visited = [AtomicUsize::new(0), AtomicUsize::new(0)];
            pool.scope_chunks(2, &|idx| {
                visited[idx].fetch_add(1, AtomicOrdering::SeqCst);
                if std::thread::current().id() != caller_tid {
                    h2.fetch_add(1, AtomicOrdering::SeqCst);
                }
                b2.wait();
            });
            assert_eq!(visited[0].load(AtomicOrdering::SeqCst), 1);
            assert_eq!(visited[1].load(AtomicOrdering::SeqCst), 1);
        });

        t1.join().expect("caller 1 finished");
        t2.join().expect("caller 2 finished");
        assert_eq!(worker_hits_a.load(AtomicOrdering::SeqCst), 1);
        assert_eq!(worker_hits_b.load(AtomicOrdering::SeqCst), 1);

        shutdown_test_pool(pool, handles);
    }

    #[test]
    fn caller_panic_does_not_deadlock_pool_or_break_subsequent_calls() {
        let (pool, handles) = spawn_test_pool(1);

        let panic_result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            pool.scope_chunks(4, &|_idx| {
                panic!("simulated chunk panic");
            });
        }));
        assert!(panic_result.is_err());

        let caller_tid = std::thread::current().id();
        let barrier = std::sync::Barrier::new(2);
        let used_worker = AtomicUsize::new(0);
        let visited = (0..2).map(|_| AtomicUsize::new(0)).collect::<Vec<_>>();
        pool.scope_chunks(2, &|idx| {
            visited[idx].fetch_add(1, AtomicOrdering::SeqCst);
            if std::thread::current().id() != caller_tid {
                used_worker.fetch_add(1, AtomicOrdering::SeqCst);
            }
            barrier.wait();
        });
        for slot in &visited {
            assert_eq!(slot.load(AtomicOrdering::SeqCst), 1);
        }
        assert_eq!(used_worker.load(AtomicOrdering::SeqCst), 1);

        shutdown_test_pool(pool, handles);
    }

    #[test]
    fn scope_chunks_cancellable_stops_claiming_chunks_immediately_when_aborted() {
        let pool = SearchPool::init_global();
        let cancel = AtomicBool::new(true);
        let ran = AtomicUsize::new(0);
        pool.scope_chunks_cancellable(16, Some(&cancel), &|_idx| {
            ran.fetch_add(1, AtomicOrdering::SeqCst);
        });
        assert_eq!(ran.load(AtomicOrdering::SeqCst), 0);

        let cancel2 = AtomicBool::new(false);
        let ran2 = AtomicUsize::new(0);
        pool.scope_chunks_cancellable(64, Some(&cancel2), &|_idx| {
            ran2.fetch_add(1, AtomicOrdering::SeqCst);
            cancel2.store(true, AtomicOrdering::Release);
        });
        assert!(ran2.load(AtomicOrdering::SeqCst) < 64);
    }
}
