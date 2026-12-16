pub mod frame_cache {
    use std::collections::{HashMap, VecDeque};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard};

    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::{ExtendedColorType, ImageEncoder};
    use serde::{Deserialize, Serialize};
    use tuff_native_core::ProtocolError;

    use crate::error::ScreenshotError;
    use crate::model::{AxisScale, DescriptorId, GlobalDipRect, PngCompression};

    pub const DEFAULT_MAX_CACHED_FRAMES: usize = 8;
    pub const DEFAULT_MAX_CACHED_BYTES: usize = 256 * 1024 * 1024;

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
    #[serde(rename_all = "lowercase")]
    pub enum RawPixelFormat {
        Bgra8,
        Rgba8,
    }

    impl RawPixelFormat {
        pub const fn as_protocol_str(self) -> &'static str {
            match self {
                Self::Bgra8 => "bgra8",
                Self::Rgba8 => "rgba8",
            }
        }
    }

    #[derive(Debug, Clone)]
    pub struct CachedFrame {
        pub frame_id: String,
        pub session_id: String,
        pub generation: DescriptorId,
        pub global_rect: GlobalDipRect,
        pub output_scale: AxisScale,
        pub width: u32,
        pub height: u32,
        pub stride: u32,
        pub pixel_format: RawPixelFormat,
        pub bytes: Arc<Vec<u8>>,
    }

    #[derive(Debug, Clone, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct ReleaseSessionStats {
        pub released_frames: usize,
        pub released_bytes: u64,
        pub remaining_frames: usize,
        pub remaining_bytes: u64,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct FrameCacheStats {
        pub frame_count: usize,
        pub total_bytes: usize,
    }

    #[derive(Default)]
    struct CacheInner {
        frames: HashMap<String, Arc<CachedFrame>>,
        lru_order: VecDeque<String>,
        total_bytes: usize,
    }

    /// Bounded LRU session cache storing raw BGRA/RGBA display frames in native memory so
    /// live overlays, magnifiers, and clipboard copies skip PNG encode/decode completely.
    pub struct SessionFrameCache {
        max_frames: usize,
        max_bytes: usize,
        next_id: AtomicU64,
        inner: Mutex<CacheInner>,
    }

    impl Default for SessionFrameCache {
        fn default() -> Self {
            Self::new()
        }
    }

    impl SessionFrameCache {
        pub fn new() -> Self {
            Self::with_limits(DEFAULT_MAX_CACHED_FRAMES, DEFAULT_MAX_CACHED_BYTES)
        }

        pub fn with_limits(max_frames: usize, max_bytes: usize) -> Self {
            Self {
                max_frames: max_frames.max(1),
                max_bytes,
                next_id: AtomicU64::new(0),
                inner: Mutex::new(CacheInner::default()),
            }
        }

        #[allow(clippy::too_many_arguments)]
        pub fn insert(
            &self,
            session_id: String,
            generation: DescriptorId,
            global_rect: GlobalDipRect,
            output_scale: AxisScale,
            width: u32,
            height: u32,
            pixel_format: RawPixelFormat,
            bytes: Vec<u8>,
        ) -> Result<Arc<CachedFrame>, ProtocolError> {
            let stride = width
                .checked_mul(4)
                .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
            let expected_len = usize::try_from(stride)
                .ok()
                .and_then(|s| usize::try_from(height).ok().and_then(|h| s.checked_mul(h)))
                .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
            if width == 0 || height == 0 || bytes.len() != expected_len {
                return Err(ScreenshotError::BackendFailed.to_protocol_error());
            }
            let frame_bytes = bytes.len();
            if frame_bytes > self.max_bytes {
                return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
            }

            let seq = self.next_id.fetch_add(1, Ordering::AcqRel) + 1;
            let frame_id = format!("frame:{seq}");
            let entry = Arc::new(CachedFrame {
                frame_id: frame_id.clone(),
                session_id,
                generation,
                global_rect,
                output_scale,
                width,
                height,
                stride,
                pixel_format,
                bytes: Arc::new(bytes),
            });

            let mut inner = lock_inner(&self.inner);
            while inner.frames.len() >= self.max_frames
                || inner.total_bytes.saturating_add(frame_bytes) > self.max_bytes
            {
                let Some(oldest_id) = inner.lru_order.pop_front() else {
                    break;
                };
                if let Some(removed) = inner.frames.remove(&oldest_id) {
                    inner.total_bytes = inner.total_bytes.saturating_sub(removed.bytes.len());
                }
            }
            inner.total_bytes = inner.total_bytes.saturating_add(frame_bytes);
            inner.frames.insert(frame_id.clone(), Arc::clone(&entry));
            inner.lru_order.push_back(frame_id);
            Ok(entry)
        }

        pub fn get(&self, frame_id: &str) -> Option<Arc<CachedFrame>> {
            let mut inner = lock_inner(&self.inner);
            let frame = inner.frames.get(frame_id).cloned()?;
            if let Some(pos) = inner.lru_order.iter().position(|id| id == frame_id) {
                inner.lru_order.remove(pos);
                inner.lru_order.push_back(frame_id.to_string());
            }
            Some(frame)
        }

        pub fn release(
            &self,
            session_id: Option<&str>,
            frame_ids: Option<&[String]>,
            clear_all: bool,
        ) -> ReleaseSessionStats {
            let mut inner = lock_inner(&self.inner);
            let mut released_frames = 0usize;
            let mut released_bytes = 0u64;

            if clear_all {
                released_frames = inner.frames.len();
                released_bytes = inner.total_bytes as u64;
                inner.frames.clear();
                inner.lru_order.clear();
                inner.total_bytes = 0;
            } else {
                let mut to_remove: Vec<String> = Vec::new();
                if let Some(ids) = frame_ids {
                    for id in ids {
                        if let Some(frame) = inner.frames.get(id)
                            && session_id.is_none_or(|sid| frame.session_id == sid)
                        {
                            to_remove.push(id.clone());
                        }
                    }
                } else if let Some(sid) = session_id {
                    for (id, frame) in &inner.frames {
                        if frame.session_id == sid {
                            to_remove.push(id.clone());
                        }
                    }
                }

                for id in &to_remove {
                    if let Some(removed) = inner.frames.remove(id) {
                        released_frames += 1;
                        let len = removed.bytes.len();
                        released_bytes = released_bytes.saturating_add(len as u64);
                        inner.total_bytes = inner.total_bytes.saturating_sub(len);
                    }
                }
                if !to_remove.is_empty() {
                    let inner_ref = &mut *inner;
                    inner_ref
                        .lru_order
                        .retain(|id| inner_ref.frames.contains_key(id));
                }
            }

            ReleaseSessionStats {
                released_frames,
                released_bytes,
                remaining_frames: inner.frames.len(),
                remaining_bytes: inner.total_bytes as u64,
            }
        }

        pub fn stats(&self) -> FrameCacheStats {
            let inner = lock_inner(&self.inner);
            FrameCacheStats {
                frame_count: inner.frames.len(),
                total_bytes: inner.total_bytes,
            }
        }
    }

    fn lock_inner(mutex: &Mutex<CacheInner>) -> MutexGuard<'_, CacheInner> {
        mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Zero-clone PNG encoding directly from an immutable RGBA8 byte slice.
    /// Uses `CompressionType::Fast` + `FilterType::Sub` by default to cut encode latency by ~5x.
    pub fn encode_rgba_png(
        rgba_bytes: &[u8],
        width: u32,
        height: u32,
        compression: PngCompression,
    ) -> Result<Vec<u8>, ProtocolError> {
        let expected = usize::try_from(width)
            .ok()
            .and_then(|w| usize::try_from(height).ok().and_then(|h| w.checked_mul(h)))
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
        if width == 0 || height == 0 || rgba_bytes.len() != expected {
            return Err(ScreenshotError::BackendFailed.to_protocol_error());
        }
        let mut png = Vec::with_capacity((expected / 4).max(1024));
        let encoder = match compression {
            PngCompression::Fast => {
                PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub)
            }
            PngCompression::Default => PngEncoder::new_with_quality(
                &mut png,
                CompressionType::Default,
                FilterType::Adaptive,
            ),
        };
        encoder
            .write_image(rgba_bytes, width, height, ExtendedColorType::Rgba8)
            .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;
        Ok(png)
    }

    /// Lossless R<->B channel swap in place (`RGBA8 <-> BGRA8`).
    #[inline]
    pub fn swizzle_rb_in_place(bytes: &mut [u8]) {
        for px in bytes.as_chunks_mut::<4>().0 {
            px.swap(0, 2);
        }
    }

    /// Lossless R<->B channel swap into a freshly allocated buffer (`RGBA8 <-> BGRA8`).
    #[inline]
    pub fn swizzle_rb_copy(src: &[u8]) -> Vec<u8> {
        let mut out = vec![0_u8; src.len()];
        for (s, d) in src
            .as_chunks::<4>()
            .0
            .iter()
            .zip(out.as_chunks_mut::<4>().0)
        {
            d[0] = s[2];
            d[1] = s[1];
            d[2] = s[0];
            d[3] = s[3];
        }
        out
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn rect() -> GlobalDipRect {
            GlobalDipRect::new(0.0, 0.0, 10.0, 10.0).unwrap()
        }

        fn scale() -> AxisScale {
            AxisScale::new(1.0, 1.0).unwrap()
        }

        fn test_generation() -> DescriptorId {
            DescriptorId::new("generation:test").unwrap()
        }

        #[test]
        fn enforces_max_frame_count_and_lru_eviction() {
            let cache = SessionFrameCache::with_limits(3, 1024 * 1024);
            let f1 = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![1; 16],
                )
                .unwrap();
            let f2 = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![2; 16],
                )
                .unwrap();
            let f3 = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![3; 16],
                )
                .unwrap();

            assert!(cache.get(&f1.frame_id).is_some());
            let f4 = cache
                .insert(
                    "s2".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![4; 16],
                )
                .unwrap();

            assert_eq!(
                cache.stats(),
                FrameCacheStats {
                    frame_count: 3,
                    total_bytes: 48
                }
            );
            assert!(cache.get(&f2.frame_id).is_none());
            assert!(cache.get(&f1.frame_id).is_some());
            assert!(cache.get(&f3.frame_id).is_some());
            assert!(cache.get(&f4.frame_id).is_some());

            let rel = cache.release(Some("s1"), None, false);
            assert_eq!(rel.released_frames, 2);
            assert_eq!(rel.released_bytes, 32);
            assert_eq!(rel.remaining_frames, 1);
            assert_eq!(rel.remaining_bytes, 16);
            assert!(cache.get(&f4.frame_id).is_some());
        }

        #[test]
        fn enforces_max_byte_budget_and_rejects_oversized_single_frame() {
            let cache = SessionFrameCache::with_limits(8, 32);
            let f1 = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![1; 16],
                )
                .unwrap();
            let f2 = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![2; 16],
                )
                .unwrap();
            let f3 = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    2,
                    2,
                    RawPixelFormat::Bgra8,
                    vec![3; 16],
                )
                .unwrap();
            assert_eq!(cache.stats().total_bytes, 32);
            assert!(cache.get(&f1.frame_id).is_none());
            assert!(cache.get(&f2.frame_id).is_some());
            assert!(cache.get(&f3.frame_id).is_some());

            let err = cache
                .insert(
                    "s1".into(),
                    test_generation(),
                    rect(),
                    scale(),
                    4,
                    4,
                    RawPixelFormat::Bgra8,
                    vec![9; 64],
                )
                .unwrap_err();
            assert_eq!(err.code, "SCREENSHOT_OUTPUT_TOO_LARGE");
        }

        #[test]
        fn fast_png_roundtrips_pixels_without_cloning() {
            let rgba = vec![
                10, 20, 30, 255, 40, 50, 60, 128, 70, 80, 90, 255, 100, 110, 120, 0,
            ];
            let fast = encode_rgba_png(&rgba, 2, 2, PngCompression::Fast).unwrap();
            assert_eq!(&fast[..4], &[0x89, b'P', b'N', b'G']);
            let decoded = image::load_from_memory(&fast).unwrap().into_rgba8();
            assert_eq!(decoded.as_raw().as_slice(), rgba.as_slice());
        }
    }
}

use std::collections::{HashMap, HashSet};
use std::io::Cursor;

use image::{ImageFormat, ImageReader, Rgba, RgbaImage, imageops};
use serde::Deserialize;
use serde_json::Value;
use tuff_native_core::{InputAttachment, ProtocolError};

use crate::error::ScreenshotError;
use crate::frame_cache::{RawPixelFormat, SessionFrameCache, encode_rgba_png, swizzle_rb_in_place};
use crate::limits::ScreenshotLimits;
use crate::model::{AxisScale, DisplayLocalPixelRect, GlobalDipRect, PixelSize, PngCompression};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ComposeOutputFormat {
    #[default]
    Png,
    Bgra,
    Rgba,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposeInput {
    generation: String,
    rect: GlobalDipRect,
    sources: Vec<ComposeSource>,
    #[serde(default)]
    effects: ComposeEffects,
    #[serde(default)]
    output_format: ComposeOutputFormat,
    #[serde(default)]
    compression: PngCompression,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CropCachedInput {
    #[serde(default)]
    session_id: Option<String>,
    generation: String,
    rect: GlobalDipRect,
    sources: Vec<CropCachedSource>,
    #[serde(default)]
    effects: ComposeEffects,
    output: CropCachedOutput,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CropCachedSource {
    frame_id: String,
    #[serde(default)]
    global_rect: Option<GlobalDipRect>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CropCachedOutput {
    format: ComposeOutputFormat,
    #[serde(default)]
    compression: PngCompression,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ReadPixelFormat {
    #[default]
    Bgra,
    Rgba,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadCachedFrameInput {
    frame_id: String,
    #[serde(default)]
    pixel_format: ReadPixelFormat,
    #[serde(default)]
    pixel_rect: Option<DisplayLocalPixelRect>,
    #[serde(default)]
    max_edge: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseSessionInput {
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub frame_ids: Option<Vec<String>>,
    #[serde(default)]
    pub clear_all: bool,
}

#[derive(Debug)]
pub struct ReadCachedFrameOutput {
    pub frame_id: String,
    pub session_id: String,
    pub global_rect: GlobalDipRect,
    pub output_scale: AxisScale,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub pixel_format: RawPixelFormat,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposeSource {
    global_rect: GlobalDipRect,
    image_parts: Vec<ComposePart>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposePart {
    attachment_id: String,
    offset: u64,
    byte_length: u64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposeEffects {
    #[serde(default)]
    border: bool,
    #[serde(default)]
    shadow: bool,
    #[serde(default)]
    corner_radius: f64,
}

#[derive(Debug)]
pub struct ComposedCapture {
    pub generation: String,
    pub global_rect: GlobalDipRect,
    pub output_scale: AxisScale,
    pub width: u32,
    pub height: u32,
    pub png_bytes: Vec<u8>,
    pub raw_pixels: Option<(RawPixelFormat, Vec<u8>)>,
}

pub fn compose_region(
    payload: Value,
    attachments: Vec<InputAttachment>,
    limits: ScreenshotLimits,
) -> Result<ComposedCapture, ProtocolError> {
    let input: ComposeInput = serde_json::from_value(payload)
        .map_err(|_| ScreenshotError::InvalidRegion.to_protocol_error())?;
    if !input.effects.corner_radius.is_finite()
        || input.effects.corner_radius < 0.0
        || input.effects.corner_radius > 128.0
    {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    if input.generation.is_empty()
        || input.generation.len() > 128
        || input.sources.is_empty()
        || input.sources.len() > limits.max_displays()
        || attachments.is_empty()
    {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }

    let attachment_map: HashMap<&str, &InputAttachment> = attachments
        .iter()
        .map(|attachment| (attachment.descriptor.id.as_str(), attachment))
        .collect();
    // Every attachment any source names, whether or not that source ends up intersecting the
    // requested rect. The post-loop check below uses this rather than `used_attachments`, which
    // only records what was actually decoded.
    let referenced_attachments: HashSet<&str> = input
        .sources
        .iter()
        .flat_map(|source| {
            source
                .image_parts
                .iter()
                .map(|part| part.attachment_id.as_str())
        })
        .collect();
    let unreferenced = attachments
        .iter()
        .any(|attachment| !referenced_attachments.contains(attachment.descriptor.id.as_str()));

    let mut used_attachments = HashSet::new();
    let mut decoded_sources = Vec::with_capacity(input.sources.len());
    let mut working_set_bytes: u64 = 0;
    let mut output_scale = AxisScale::new(limits.min_output_scale(), limits.min_output_scale())
        .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;

    for source in input.sources {
        let Some(intersection) = source.global_rect.intersection(input.rect) else {
            continue;
        };
        let png_bytes = assemble_source(
            &source.image_parts,
            &attachment_map,
            &mut used_attachments,
            limits,
        )?;
        // Budget the decoded bitmaps before allocating any of them. The header is read on its own
        // because a PNG's compression ratio has no lower bound: `max_packet_attachment_bytes`
        // bounds the *compressed* attachment, and `max_static_output_pixels` bounds only the final
        // canvas, so neither one bounds what the decoder is about to allocate. Checking after the
        // decode would just report a blow-up that already happened. Every other capture path
        // budgets this (backend/xcap.rs, backend/macos/actor.rs, region_plan.rs); this one did not.
        let (source_width, source_height) =
            ImageReader::with_format(Cursor::new(&png_bytes), ImageFormat::Png)
                .into_dimensions()
                .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;
        working_set_bytes = u64::from(source_width)
            .checked_mul(u64::from(source_height))
            .and_then(|pixels| pixels.checked_mul(4))
            .and_then(|bytes| working_set_bytes.checked_add(bytes))
            .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
        if working_set_bytes > limits.max_static_working_set_bytes() {
            return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
        }
        let image = image::load_from_memory_with_format(&png_bytes, ImageFormat::Png)
            .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?
            .into_rgba8();
        let source_scale = AxisScale::new(
            f64::from(image.width()) / source.global_rect.width(),
            f64::from(image.height()) / source.global_rect.height(),
        )
        .map_err(|_| ScreenshotError::InvalidRegion.to_protocol_error())?;
        output_scale = output_scale.maximum(source_scale);
        decoded_sources.push((source.global_rect, intersection, source_scale, image));
    }

    // Requiring every attachment to have been *decoded* made the skip branch above unreachable: a
    // source that does not intersect the rect never consumes its attachments, so freezing three
    // displays and composing a region across two of them failed the whole request with
    // SCREENSHOT_INVALID_REGION (#847). What the check is for - refusing payload no source asked
    // for - is preserved by testing against the referenced set instead.
    if decoded_sources.is_empty() || unreferenced {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    let output_size = PixelSize::new(
        scaled_edge(input.rect.width(), output_scale.x())?,
        scaled_edge(input.rect.height(), output_scale.y())?,
    )
    .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    if output_size
        .pixel_count()
        .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?
        > limits.max_static_output_pixels()
    {
        return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
    }

    let mut canvas = RgbaImage::new(output_size.width(), output_size.height());
    for (source_rect, intersection, source_scale, source_image) in decoded_sources {
        let source_left = scaled_offset(intersection.x() - source_rect.x(), source_scale.x())?;
        let source_top = scaled_offset(intersection.y() - source_rect.y(), source_scale.y())?;
        let source_right = scaled_offset(intersection.right() - source_rect.x(), source_scale.x())?;
        let source_bottom =
            scaled_offset(intersection.bottom() - source_rect.y(), source_scale.y())?;
        let source_width = source_right.saturating_sub(source_left);
        let source_height = source_bottom.saturating_sub(source_top);
        if source_width == 0 || source_height == 0 {
            continue;
        }
        let cropped = imageops::crop_imm(
            &source_image,
            source_left,
            source_top,
            source_width,
            source_height,
        )
        .to_image();

        let destination_left = scaled_offset(intersection.x() - input.rect.x(), output_scale.x())?;
        let destination_top = scaled_offset(intersection.y() - input.rect.y(), output_scale.y())?;
        let destination_right =
            scaled_offset(intersection.right() - input.rect.x(), output_scale.x())?;
        let destination_bottom =
            scaled_offset(intersection.bottom() - input.rect.y(), output_scale.y())?;
        let destination_width = destination_right.saturating_sub(destination_left);
        let destination_height = destination_bottom.saturating_sub(destination_top);
        if destination_width == 0 || destination_height == 0 {
            continue;
        }
        let rendered =
            if cropped.width() == destination_width && cropped.height() == destination_height {
                cropped
            } else {
                imageops::resize(
                    &cropped,
                    destination_width,
                    destination_height,
                    imageops::FilterType::Lanczos3,
                )
            };
        imageops::replace(
            &mut canvas,
            &rendered,
            i64::from(destination_left),
            i64::from(destination_top),
        );
    }

    apply_effects(&mut canvas, &input.effects, output_scale);
    finalize_composed_canvas(
        input.generation,
        input.rect,
        output_scale,
        canvas,
        input.output_format,
        input.compression,
    )
}

fn finalize_composed_canvas(
    generation: String,
    global_rect: GlobalDipRect,
    output_scale: AxisScale,
    canvas: RgbaImage,
    format: ComposeOutputFormat,
    compression: PngCompression,
) -> Result<ComposedCapture, ProtocolError> {
    let width = canvas.width();
    let height = canvas.height();
    let (png_bytes, raw_pixels) = match format {
        ComposeOutputFormat::Png => (
            encode_rgba_png(canvas.as_raw(), width, height, compression)?,
            None,
        ),
        ComposeOutputFormat::Rgba => (Vec::new(), Some((RawPixelFormat::Rgba8, canvas.into_raw()))),
        ComposeOutputFormat::Bgra => {
            let mut raw = canvas.into_raw();
            swizzle_rb_in_place(&mut raw);
            (Vec::new(), Some((RawPixelFormat::Bgra8, raw)))
        }
    };
    Ok(ComposedCapture {
        generation,
        global_rect,
        output_scale,
        width,
        height,
        png_bytes,
        raw_pixels,
    })
}

#[allow(clippy::too_many_arguments)]
fn crop_raw_bytes(
    src: &[u8],
    src_width: u32,
    src_format: RawPixelFormat,
    dst_format: RawPixelFormat,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, ProtocolError> {
    let src_stride = usize::try_from(src_width)
        .ok()
        .and_then(|w| w.checked_mul(4))
        .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    let dst_stride = usize::try_from(width)
        .ok()
        .and_then(|w| w.checked_mul(4))
        .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    let x_bytes = usize::try_from(x)
        .ok()
        .and_then(|v| v.checked_mul(4))
        .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    let rows =
        usize::try_from(height).map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    let y_start =
        usize::try_from(y).map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    let total = dst_stride
        .checked_mul(rows)
        .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    let mut out = vec![0_u8; total];
    let swap = src_format != dst_format;
    for row in 0..rows {
        let s_off = (y_start + row)
            .checked_mul(src_stride)
            .and_then(|o| o.checked_add(x_bytes))
            .ok_or_else(|| ScreenshotError::BackendFailed.to_protocol_error())?;
        let s_row = src
            .get(s_off..s_off + dst_stride)
            .ok_or_else(|| ScreenshotError::BackendFailed.to_protocol_error())?;
        let d_row = &mut out[row * dst_stride..(row + 1) * dst_stride];
        if !swap {
            d_row.copy_from_slice(s_row);
        } else {
            for (sp, dp) in s_row
                .as_chunks::<4>()
                .0
                .iter()
                .zip(d_row.as_chunks_mut::<4>().0)
            {
                dp[0] = sp[2];
                dp[1] = sp[1];
                dp[2] = sp[0];
                dp[3] = sp[3];
            }
        }
    }
    Ok(out)
}

/// Crops and composes directly from native cached raw frames with ZERO PNG decode.
/// Shares exact geometry, Lanczos scaling, and effects math with `compose_region` for
/// 100% pixel-identical SHA-256 parity.
pub fn crop_cached_region(
    payload: Value,
    cache: &SessionFrameCache,
    limits: ScreenshotLimits,
) -> Result<ComposedCapture, ProtocolError> {
    let input: CropCachedInput = serde_json::from_value(payload)
        .map_err(|_| ScreenshotError::InvalidRegion.to_protocol_error())?;
    if !input.effects.corner_radius.is_finite()
        || input.effects.corner_radius < 0.0
        || input.effects.corner_radius > 128.0
    {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    if input.generation.is_empty()
        || input.generation.len() > 128
        || input.sources.is_empty()
        || input.sources.len() > limits.max_displays()
    {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }

    let mut resolved_sources = Vec::with_capacity(input.sources.len());
    let mut working_set_bytes: u64 = 0;
    let mut output_scale = AxisScale::new(limits.min_output_scale(), limits.min_output_scale())
        .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;

    for src in input.sources {
        let Some(frame) = cache.get(&src.frame_id) else {
            return Err(ScreenshotError::FrameUnavailable.to_protocol_error());
        };
        if let Some(ref sid) = input.session_id
            && frame.session_id != *sid
        {
            return Err(ScreenshotError::FrameUnavailable.to_protocol_error());
        }
        let source_rect = src.global_rect.unwrap_or(frame.global_rect);
        let Some(intersection) = source_rect.intersection(input.rect) else {
            continue;
        };
        working_set_bytes = u64::from(frame.width)
            .checked_mul(u64::from(frame.height))
            .and_then(|px| px.checked_mul(4))
            .and_then(|bytes| working_set_bytes.checked_add(bytes))
            .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
        if working_set_bytes > limits.max_static_working_set_bytes() {
            return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
        }
        let source_scale = AxisScale::new(
            f64::from(frame.width) / source_rect.width(),
            f64::from(frame.height) / source_rect.height(),
        )
        .map_err(|_| ScreenshotError::InvalidRegion.to_protocol_error())?;
        output_scale = output_scale.maximum(source_scale);
        resolved_sources.push((source_rect, intersection, source_scale, frame));
    }

    if resolved_sources.is_empty() {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    let output_size = PixelSize::new(
        scaled_edge(input.rect.width(), output_scale.x())?,
        scaled_edge(input.rect.height(), output_scale.y())?,
    )
    .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    if output_size
        .pixel_count()
        .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?
        > limits.max_static_output_pixels()
    {
        return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
    }

    let has_effects =
        input.effects.border || input.effects.shadow || input.effects.corner_radius > 0.0;

    // Fast path: single 1:1 cached display crop with no effects and raw BGRA/RGBA output.
    if !has_effects
        && resolved_sources.len() == 1
        && matches!(
            input.output.format,
            ComposeOutputFormat::Bgra | ComposeOutputFormat::Rgba
        )
    {
        let (source_rect, intersection, source_scale, ref frame) = resolved_sources[0];
        let source_left = scaled_offset(intersection.x() - source_rect.x(), source_scale.x())?;
        let source_top = scaled_offset(intersection.y() - source_rect.y(), source_scale.y())?;
        let source_right = scaled_offset(intersection.right() - source_rect.x(), source_scale.x())?
            .min(frame.width);
        let source_bottom =
            scaled_offset(intersection.bottom() - source_rect.y(), source_scale.y())?
                .min(frame.height);
        let source_width = source_right.saturating_sub(source_left);
        let source_height = source_bottom.saturating_sub(source_top);

        let dest_left = scaled_offset(intersection.x() - input.rect.x(), output_scale.x())?;
        let dest_top = scaled_offset(intersection.y() - input.rect.y(), output_scale.y())?;
        let dest_right = scaled_offset(intersection.right() - input.rect.x(), output_scale.x())?;
        let dest_bottom = scaled_offset(intersection.bottom() - input.rect.y(), output_scale.y())?;
        let dest_width = dest_right.saturating_sub(dest_left);
        let dest_height = dest_bottom.saturating_sub(dest_top);

        if dest_left == 0
            && dest_top == 0
            && source_width == dest_width
            && source_height == dest_height
            && dest_width == output_size.width()
            && dest_height == output_size.height()
            && source_width > 0
            && source_height > 0
        {
            let target_fmt = match input.output.format {
                ComposeOutputFormat::Bgra => RawPixelFormat::Bgra8,
                ComposeOutputFormat::Rgba => RawPixelFormat::Rgba8,
                ComposeOutputFormat::Png => unreachable!(),
            };
            let raw = crop_raw_bytes(
                &frame.bytes,
                frame.width,
                frame.pixel_format,
                target_fmt,
                source_left,
                source_top,
                source_width,
                source_height,
            )?;
            return Ok(ComposedCapture {
                generation: input.generation,
                global_rect: input.rect,
                output_scale,
                width: output_size.width(),
                height: output_size.height(),
                png_bytes: Vec::new(),
                raw_pixels: Some((target_fmt, raw)),
            });
        }
    }

    let mut canvas = RgbaImage::new(output_size.width(), output_size.height());
    for (source_rect, intersection, source_scale, frame) in resolved_sources {
        let source_left = scaled_offset(intersection.x() - source_rect.x(), source_scale.x())?;
        let source_top = scaled_offset(intersection.y() - source_rect.y(), source_scale.y())?;
        let source_right = scaled_offset(intersection.right() - source_rect.x(), source_scale.x())?
            .min(frame.width);
        let source_bottom =
            scaled_offset(intersection.bottom() - source_rect.y(), source_scale.y())?
                .min(frame.height);
        let source_width = source_right.saturating_sub(source_left);
        let source_height = source_bottom.saturating_sub(source_top);
        if source_width == 0 || source_height == 0 {
            continue;
        }
        let cropped_rgba_bytes = crop_raw_bytes(
            &frame.bytes,
            frame.width,
            frame.pixel_format,
            RawPixelFormat::Rgba8,
            source_left,
            source_top,
            source_width,
            source_height,
        )?;
        let cropped = RgbaImage::from_raw(source_width, source_height, cropped_rgba_bytes)
            .ok_or_else(|| ScreenshotError::BackendFailed.to_protocol_error())?;

        let destination_left = scaled_offset(intersection.x() - input.rect.x(), output_scale.x())?;
        let destination_top = scaled_offset(intersection.y() - input.rect.y(), output_scale.y())?;
        let destination_right =
            scaled_offset(intersection.right() - input.rect.x(), output_scale.x())?;
        let destination_bottom =
            scaled_offset(intersection.bottom() - input.rect.y(), output_scale.y())?;
        let destination_width = destination_right.saturating_sub(destination_left);
        let destination_height = destination_bottom.saturating_sub(destination_top);
        if destination_width == 0 || destination_height == 0 {
            continue;
        }
        let rendered =
            if cropped.width() == destination_width && cropped.height() == destination_height {
                cropped
            } else {
                imageops::resize(
                    &cropped,
                    destination_width,
                    destination_height,
                    imageops::FilterType::Lanczos3,
                )
            };
        imageops::replace(
            &mut canvas,
            &rendered,
            i64::from(destination_left),
            i64::from(destination_top),
        );
    }

    apply_effects(&mut canvas, &input.effects, output_scale);
    finalize_composed_canvas(
        input.generation,
        input.rect,
        output_scale,
        canvas,
        input.output.format,
        input.output.compression,
    )
}

/// Reads a raw patch, downscaled preview, or full raw frame directly from the native session cache.
pub fn read_cached_frame(
    payload: Value,
    cache: &SessionFrameCache,
    limits: ScreenshotLimits,
) -> Result<ReadCachedFrameOutput, ProtocolError> {
    let input: ReadCachedFrameInput =
        serde_json::from_value(payload).map_err(|_| ProtocolError::invalid_argument())?;
    let Some(frame) = cache.get(&input.frame_id) else {
        return Err(ScreenshotError::FrameUnavailable.to_protocol_error());
    };
    let target_fmt = match input.pixel_format {
        ReadPixelFormat::Bgra => RawPixelFormat::Bgra8,
        ReadPixelFormat::Rgba => RawPixelFormat::Rgba8,
    };
    let (crop_x, crop_y, crop_w, crop_h) = match input.pixel_rect {
        Some(rect) => {
            if rect.right() > frame.width || rect.bottom() > frame.height {
                return Err(ScreenshotError::InvalidRegion.to_protocol_error());
            }
            (rect.x(), rect.y(), rect.width(), rect.height())
        }
        None => (0, 0, frame.width, frame.height),
    };

    let needs_resize = input
        .max_edge
        .is_some_and(|edge| edge > 0 && crop_w.max(crop_h) > edge);
    let (out_w, out_h, bytes) = if needs_resize {
        let max_edge = input.max_edge.unwrap();
        let long_edge = crop_w.max(crop_h);
        let scaled_w =
            ((u64::from(crop_w) * u64::from(max_edge)) / u64::from(long_edge)).max(1) as u32;
        let scaled_h =
            ((u64::from(crop_h) * u64::from(max_edge)) / u64::from(long_edge)).max(1) as u32;
        let rgba_crop = crop_raw_bytes(
            &frame.bytes,
            frame.width,
            frame.pixel_format,
            RawPixelFormat::Rgba8,
            crop_x,
            crop_y,
            crop_w,
            crop_h,
        )?;
        let img = RgbaImage::from_raw(crop_w, crop_h, rgba_crop)
            .ok_or_else(|| ScreenshotError::BackendFailed.to_protocol_error())?;
        let resized = imageops::resize(&img, scaled_w, scaled_h, imageops::FilterType::Triangle);
        let mut raw = resized.into_raw();
        if target_fmt == RawPixelFormat::Bgra8 {
            swizzle_rb_in_place(&mut raw);
        }
        (scaled_w, scaled_h, raw)
    } else {
        let raw = crop_raw_bytes(
            &frame.bytes,
            frame.width,
            frame.pixel_format,
            target_fmt,
            crop_x,
            crop_y,
            crop_w,
            crop_h,
        )?;
        (crop_w, crop_h, raw)
    };

    let pixel_size = PixelSize::new(out_w, out_h)
        .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;
    if pixel_size
        .pixel_count()
        .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?
        > limits.max_static_output_pixels()
    {
        return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
    }
    let stride = out_w
        .checked_mul(4)
        .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    Ok(ReadCachedFrameOutput {
        frame_id: frame.frame_id.clone(),
        session_id: frame.session_id.clone(),
        global_rect: frame.global_rect,
        output_scale: frame.output_scale,
        width: out_w,
        height: out_h,
        stride,
        pixel_format: target_fmt,
        bytes,
    })
}

fn assemble_source(
    parts: &[ComposePart],
    attachment_map: &HashMap<&str, &InputAttachment>,
    used_attachments: &mut HashSet<String>,
    limits: ScreenshotLimits,
) -> Result<Vec<u8>, ProtocolError> {
    if parts.is_empty() || parts.len() > tuff_native_core::MAX_ATTACHMENT_COUNT {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    let mut bytes = Vec::new();
    let mut expected_offset = 0_u64;
    for part in parts {
        if part.offset != expected_offset || part.byte_length == 0 {
            return Err(ScreenshotError::InvalidRegion.to_protocol_error());
        }
        let attachment = attachment_map
            .get(part.attachment_id.as_str())
            .ok_or_else(|| ScreenshotError::InvalidRegion.to_protocol_error())?;
        if !used_attachments.insert(part.attachment_id.clone())
            || attachment.descriptor.media_type.as_deref() != Some("image/png")
            || u64::try_from(attachment.data.len()).ok() != Some(part.byte_length)
        {
            return Err(ScreenshotError::InvalidRegion.to_protocol_error());
        }
        expected_offset = expected_offset
            .checked_add(part.byte_length)
            .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
        if expected_offset > limits.max_packet_attachment_bytes() {
            return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
        }
        bytes.extend_from_slice(&attachment.data);
    }
    Ok(bytes)
}

fn scaled_edge(points: f64, scale: f64) -> Result<u32, ProtocolError> {
    checked_pixel((points * scale).ceil())
}

fn scaled_offset(points: f64, scale: f64) -> Result<u32, ProtocolError> {
    checked_pixel((points * scale).round())
}

fn checked_pixel(value: f64) -> Result<u32, ProtocolError> {
    if !value.is_finite() || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
    }
    Ok(value as u32)
}

fn apply_effects(canvas: &mut RgbaImage, effects: &ComposeEffects, scale: AxisScale) {
    let width = canvas.width();
    let height = canvas.height();
    if width == 0 || height == 0 {
        return;
    }

    let max_scale = scale.x().max(scale.y()).max(1.0);
    let thickness = max_scale.ceil() as u32;
    let min_dim = width.min(height);
    let max_radius = f64::from(min_dim) / 2.0;
    let radius = if effects.corner_radius > 0.0 {
        (effects.corner_radius * max_scale).min(max_radius)
    } else {
        0.0
    };
    let shadow_depth = if effects.shadow {
        f64::from(thickness.saturating_mul(4).min(min_dim / 3))
    } else {
        0.0
    };
    let border_width = if effects.border {
        f64::from(thickness.min(min_dim / 2 + 1))
    } else {
        0.0
    };

    if shadow_depth <= 0.0 && border_width <= 0.0 && radius <= 0.0 {
        return;
    }

    let margin = (radius.ceil() as u32)
        .max(shadow_depth.ceil() as u32)
        .max(border_width.ceil() as u32)
        .saturating_add(2);
    let half_w = f64::from(width) / 2.0;
    let half_h = f64::from(height) / 2.0;

    for y in 0..height {
        let in_y_band = y < margin || y >= height.saturating_sub(margin);
        if in_y_band {
            for x in 0..width {
                apply_effects_pixel(
                    canvas.get_pixel_mut(x, y),
                    f64::from(x) + 0.5,
                    f64::from(y) + 0.5,
                    half_w,
                    half_h,
                    radius,
                    shadow_depth,
                    border_width,
                );
            }
        } else {
            let left_end = margin.min(width);
            for x in 0..left_end {
                apply_effects_pixel(
                    canvas.get_pixel_mut(x, y),
                    f64::from(x) + 0.5,
                    f64::from(y) + 0.5,
                    half_w,
                    half_h,
                    radius,
                    shadow_depth,
                    border_width,
                );
            }
            let right_start = width.saturating_sub(margin).max(left_end);
            for x in right_start..width {
                apply_effects_pixel(
                    canvas.get_pixel_mut(x, y),
                    f64::from(x) + 0.5,
                    f64::from(y) + 0.5,
                    half_w,
                    half_h,
                    radius,
                    shadow_depth,
                    border_width,
                );
            }
        }
    }
}

/// Signed distance from a rounded rectangle covering `[0, 2*half_w] x [0, 2*half_h]`.
/// Negative inside, zero on the perimeter, positive outside.
fn rounded_rect_sdf(px: f64, py: f64, half_w: f64, half_h: f64, radius: f64) -> f64 {
    let qx = (px - half_w).abs() - (half_w - radius);
    let qy = (py - half_h).abs() - (half_h - radius);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius
}

#[allow(clippy::too_many_arguments)]
fn apply_effects_pixel(
    pixel: &mut Rgba<u8>,
    px: f64,
    py: f64,
    half_w: f64,
    half_h: f64,
    radius: f64,
    shadow_depth: f64,
    border_width: f64,
) {
    let sdf = rounded_rect_sdf(px, py, half_w, half_h, radius);
    let outer_coverage = if radius > 0.0 {
        (0.5 - sdf).clamp(0.0, 1.0)
    } else {
        1.0
    };
    if outer_coverage <= 0.0 {
        *pixel = Rgba([0, 0, 0, 0]);
        return;
    }

    let inward = -sdf;
    if shadow_depth > 0.0 && inward > 0.0 && inward < shadow_depth {
        let t = (1.0 - inward / shadow_depth).clamp(0.0, 1.0);
        let alpha = (t * t * 24.0).round().clamp(0.0, 24.0) as u8;
        if alpha > 0 {
            blend_pixel(pixel, Rgba([0, 0, 0, alpha]));
        }
    }

    if border_width > 0.0 && inward < border_width + 0.5 {
        let inner_coverage = (border_width + 0.5 - inward).clamp(0.0, 1.0);
        let alpha = (216.0 * inner_coverage).round().clamp(0.0, 216.0) as u8;
        if alpha > 0 {
            blend_pixel(pixel, Rgba([148, 163, 184, alpha]));
        }
    }

    if radius > 0.0 && outer_coverage < 1.0 {
        let next_alpha = (f64::from(pixel[3]) * outer_coverage)
            .round()
            .clamp(0.0, 255.0) as u8;
        if next_alpha == 0 {
            *pixel = Rgba([0, 0, 0, 0]);
        } else {
            pixel[3] = next_alpha;
        }
    }
}

fn blend_pixel(destination: &mut Rgba<u8>, source: Rgba<u8>) {
    let alpha = u16::from(source[3]);
    let inverse = 255_u16.saturating_sub(alpha);
    for channel in 0..3 {
        destination[channel] = ((u16::from(source[channel]) * alpha
            + u16::from(destination[channel]) * inverse)
            / 255) as u8;
    }
    destination[3] = destination[3].max(source[3]);
}

#[cfg(test)]
mod tests {
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use serde_json::json;
    use tuff_native_core::{AttachmentDescriptor, InputAttachment, ProtocolError};

    use super::{ComposedCapture, compose_region};
    use crate::limits::ScreenshotLimits;

    fn png(color: [u8; 4], width: u32, height: u32) -> Vec<u8> {
        let image = RgbaImage::from_pixel(width, height, Rgba(color));
        let mut bytes = Vec::new();
        DynamicImage::ImageRgba8(image)
            .write_to(&mut std::io::Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn attachment(id: &str, data: Vec<u8>) -> InputAttachment {
        InputAttachment {
            descriptor: AttachmentDescriptor {
                id: id.to_string(),
                index: 0,
                byte_length: data.len() as u64,
                media_type: Some("image/png".to_string()),
                purpose: Some("frozen-display".to_string()),
            },
            data,
        }
    }

    #[test]
    fn composes_negative_origin_displays_at_native_max_scale() {
        let left = attachment("source:0", png([255, 0, 0, 255], 2, 2));
        let right = attachment("source:1", png([0, 0, 255, 255], 2, 2));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": -1.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [
                    {
                        "globalRect": { "x": -1.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left.data.len() }]
                    },
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right.data.len() }]
                    }
                ]
            }),
            vec![left, right],
            ScreenshotLimits::default(),
        )
        .unwrap();
        assert_eq!((result.width, result.height), (4, 2));
        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(image.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(image.get_pixel(3, 0).0, [0, 0, 255, 255]);
    }

    /// Three frozen displays, a region covering two of them. The third source hits the
    /// non-intersecting `continue`, so its attachment is never decoded — and requiring every
    /// attachment to have been decoded failed the whole request (#847).
    #[test]
    fn composes_across_a_subset_of_frozen_displays() {
        let left = attachment("source:0", png([255, 0, 0, 255], 2, 2));
        let right = attachment("source:1", png([0, 0, 255, 255], 2, 2));
        let far = attachment("source:2", png([0, 255, 0, 255], 2, 2));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left.data.len() }]
                    },
                    {
                        "globalRect": { "x": 1.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right.data.len() }]
                    },
                    {
                        "globalRect": { "x": 50.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:2", "offset": 0, "byteLength": far.data.len() }]
                    }
                ]
            }),
            vec![left, right, far],
            ScreenshotLimits::default(),
        )
        .unwrap();

        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(image.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(image.get_pixel(3, 0).0, [0, 0, 255, 255]);
    }

    /// The half the old check was actually guarding, and which must survive the fix: payload no
    /// source ever names is still refused.
    #[test]
    fn rejects_an_attachment_no_source_references() {
        let used = attachment("source:0", png([255, 0, 0, 255], 1, 1));
        let stray = attachment("source:stray", png([0, 255, 0, 255], 1, 1));
        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": used.data.len() }]
                }]
            }),
            vec![used, stray],
            ScreenshotLimits::default(),
        )
        .unwrap_err();

        assert_eq!(error.code, "SCREENSHOT_INVALID_REGION");
    }

    /// A request whose sources all miss the rect has nothing to compose, so it stays an error -
    /// otherwise "skipped sources are fine" would quietly mean "an empty canvas is fine".
    #[test]
    fn rejects_a_region_no_source_intersects() {
        let far = attachment("source:0", png([0, 255, 0, 255], 1, 1));
        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 50.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": far.data.len() }]
                }]
            }),
            vec![far],
            ScreenshotLimits::default(),
        )
        .unwrap_err();

        assert_eq!(error.code, "SCREENSHOT_INVALID_REGION");
    }

    #[test]
    fn keeps_uncovered_regions_transparent() {
        let source = attachment("source:0", png([10, 20, 30, 255], 1, 1));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": source.data.len() }]
                }]
            }),
            vec![source],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(image.get_pixel(1, 0).0, [0, 0, 0, 0]);
    }

    /// Two 2x2 sources, so the budget is crossed by the *sum* rather than by either one alone.
    fn compose_two_small_sources(
        limits: ScreenshotLimits,
    ) -> Result<ComposedCapture, ProtocolError> {
        let left = attachment("source:0", png([255, 0, 0, 255], 2, 2));
        let right = attachment("source:1", png([0, 0, 255, 255], 2, 2));
        compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": -1.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [
                    {
                        "globalRect": { "x": -1.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left.data.len() }]
                    },
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right.data.len() }]
                    }
                ]
            }),
            vec![left, right],
            limits,
        )
    }

    /// 2 * (2 * 2 px * 4 bytes) = 32 bytes of decoded bitmap held at once.
    const TWO_SMALL_SOURCES_BYTES: u64 = 32;

    #[test]
    fn rejects_sources_whose_decoded_bytes_exceed_the_working_set() {
        let limits = ScreenshotLimits::default()
            .with_static_working_set_bytes_for_test(TWO_SMALL_SOURCES_BYTES - 1);
        let error = compose_two_small_sources(limits).unwrap_err();
        assert_eq!(error.code, "SCREENSHOT_OUTPUT_TOO_LARGE");
    }

    #[test]
    fn composes_when_the_working_set_budget_is_exactly_met() {
        // The control for the test above: without it, an always-reject budget would look correct.
        let limits = ScreenshotLimits::default()
            .with_static_working_set_bytes_for_test(TWO_SMALL_SOURCES_BYTES);
        let result = compose_two_small_sources(limits).unwrap();
        assert_eq!((result.width, result.height), (4, 2));
    }

    #[test]
    fn budgets_the_decoded_size_rather_than_the_compressed_attachment() {
        // A solid 512x512 PNG compresses to a few hundred bytes and decodes to 1 MiB. This is the
        // gap `max_packet_attachment_bytes` cannot close, and the reason the budget has to be
        // spent against the decoded dimensions.
        let source = attachment("source:0", png([7, 7, 7, 255], 512, 512));
        let compressed = source.data.len() as u64;
        let decoded = 512 * 512 * 4;
        let limits = ScreenshotLimits::default().with_static_working_set_bytes_for_test(64 * 1024);
        assert!(
            compressed < limits.max_packet_attachment_bytes(),
            "the attachment budget must be the one that lets this through: {compressed} bytes"
        );
        assert!(compressed < 64 * 1024 && decoded > 64 * 1024);

        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": source.data.len() }]
                }]
            }),
            vec![source],
            limits,
        )
        .unwrap_err();
        assert_eq!(error.code, "SCREENSHOT_OUTPUT_TOO_LARGE");
    }

    #[test]
    fn rejects_non_contiguous_or_reused_attachment_parts() {
        let source = attachment("source:0", png([10, 20, 30, 255], 1, 1));
        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 1, "byteLength": source.data.len() }]
                }]
            }),
            vec![source],
            ScreenshotLimits::default(),
        )
        .unwrap_err();
        assert_eq!(error.code, "SCREENSHOT_INVALID_REGION");
    }

    #[test]
    fn anti_aliases_rounded_corners_and_clears_transparent_rgb() {
        let source = attachment("source:0", png([255, 255, 255, 255], 40, 40));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": source.data.len() }]
                }],
                "effects": { "cornerRadius": 10.0 }
            }),
            vec![source],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();

        assert_eq!(image.get_pixel(0, 0).0, [0, 0, 0, 0]);
        assert_eq!(image.get_pixel(39, 39).0, [0, 0, 0, 0]);
        assert_eq!(image.get_pixel(20, 20).0, [255, 255, 255, 255]);

        let has_antialiased_edge = (0..10).any(|y| {
            (0..10).any(|x| {
                let alpha = image.get_pixel(x, y)[3];
                alpha > 0 && alpha < 255
            })
        });
        assert!(
            has_antialiased_edge,
            "expected smooth sub-pixel anti-aliasing along the rounded corner arc"
        );
    }

    #[test]
    fn wraps_border_along_rounded_corners_without_double_blending_square_corners() {
        let rounded_src = attachment("source:0", png([255, 255, 255, 255], 40, 40));
        let rounded = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": rounded_src.data.len() }]
                }],
                "effects": { "border": true, "cornerRadius": 10.0 }
            }),
            vec![rounded_src],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let rounded_img = image::load_from_memory(&rounded.png_bytes)
            .unwrap()
            .into_rgba8();

        // Diagonal pixel just inside the rounded arc (center at (10, 10), radius 10: (3, 3) is at r≈9.19)
        // must carry the border stroke rather than pure white or transparent.
        let arc_pixel = rounded_img.get_pixel(3, 3).0;
        assert_eq!(arc_pixel[3], 255);
        assert!(
            arc_pixel[0] < 220,
            "expected rounded border to wrap along corner arc, got {arc_pixel:?}"
        );

        // Square border/shadow must blend corner (0, 0) identically to edge (10, 0) (no double-blend).
        let square_src = attachment("source:0", png([200, 200, 200, 255], 32, 32));
        let square = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 32.0, "height": 32.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 32.0, "height": 32.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": square_src.data.len() }]
                }],
                "effects": { "border": true, "shadow": true }
            }),
            vec![square_src],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let square_img = image::load_from_memory(&square.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(square_img.get_pixel(0, 0).0, square_img.get_pixel(16, 0).0);
        assert_eq!(square_img.get_pixel(16, 16).0, [200, 200, 200, 255]);
    }

    #[test]
    fn crop_cached_matches_compose_pixel_for_pixel_across_displays_and_effects() {
        use super::{crop_cached_region, read_cached_frame};
        use crate::frame_cache::{RawPixelFormat, SessionFrameCache, swizzle_rb_copy};
        use crate::model::{AxisScale, DescriptorId, GlobalDipRect};

        let mut left_rgba = vec![0u8; 40 * 40 * 4];
        let mut right_rgba = vec![0u8; 40 * 40 * 4];
        for y in 0..40u32 {
            for x in 0..40u32 {
                let off = ((y * 40 + x) * 4) as usize;
                left_rgba[off..off + 4].copy_from_slice(&[(x * 6) as u8, (y * 6) as u8, 200, 255]);
                right_rgba[off..off + 4].copy_from_slice(&[50, (x * 5) as u8, (y * 5) as u8, 255]);
            }
        }

        let left_png = crate::frame_cache::encode_rgba_png(
            &left_rgba,
            40,
            40,
            crate::model::PngCompression::Fast,
        )
        .unwrap();
        let right_png = crate::frame_cache::encode_rgba_png(
            &right_rgba,
            40,
            40,
            crate::model::PngCompression::Fast,
        )
        .unwrap();

        let composed = compose_region(
            json!({
                "generation": "generation:parity",
                "rect": { "x": -10.0, "y": 5.0, "width": 20.0, "height": 15.0 },
                "sources": [
                    {
                        "globalRect": { "x": -20.0, "y": 0.0, "width": 20.0, "height": 20.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left_png.len() }]
                    },
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 20.0, "height": 20.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right_png.len() }]
                    }
                ],
                "effects": { "border": true, "shadow": true, "cornerRadius": 6.0 }
            }),
            vec![
                attachment("source:0", left_png),
                attachment("source:1", right_png),
            ],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let composed_rgba = image::load_from_memory(&composed.png_bytes)
            .unwrap()
            .into_rgba8()
            .into_raw();

        let cache = SessionFrameCache::new();
        let generation = DescriptorId::new("generation:parity").unwrap();
        let f_left = cache
            .insert(
                "sess:1".into(),
                generation.clone(),
                GlobalDipRect::new(-20.0, 0.0, 20.0, 20.0).unwrap(),
                AxisScale::new(2.0, 2.0).unwrap(),
                40,
                40,
                RawPixelFormat::Bgra8,
                swizzle_rb_copy(&left_rgba),
            )
            .unwrap();
        let f_right = cache
            .insert(
                "sess:1".into(),
                generation,
                GlobalDipRect::new(0.0, 0.0, 20.0, 20.0).unwrap(),
                AxisScale::new(2.0, 2.0).unwrap(),
                40,
                40,
                RawPixelFormat::Bgra8,
                swizzle_rb_copy(&right_rgba),
            )
            .unwrap();

        let cropped_rgba = crop_cached_region(
            json!({
                "sessionId": "sess:1",
                "generation": "generation:parity",
                "rect": { "x": -10.0, "y": 5.0, "width": 20.0, "height": 15.0 },
                "sources": [
                    { "frameId": f_left.frame_id },
                    { "frameId": f_right.frame_id }
                ],
                "effects": { "border": true, "shadow": true, "cornerRadius": 6.0 },
                "output": { "format": "rgba" }
            }),
            &cache,
            ScreenshotLimits::default(),
        )
        .unwrap();
        assert_eq!(
            (cropped_rgba.width, cropped_rgba.height),
            (composed.width, composed.height)
        );
        assert!(cropped_rgba.png_bytes.is_empty());
        let (fmt, raw_bytes) = cropped_rgba.raw_pixels.unwrap();
        assert_eq!(fmt, RawPixelFormat::Rgba8);
        assert_eq!(
            raw_bytes, composed_rgba,
            "crop_cached must have 100% pixel parity with compose"
        );

        // Verify fast-path single-display BGRA crop and read_cached_frame loupe sub-rect.
        let fast_bgra = crop_cached_region(
            json!({
                "sessionId": "sess:1",
                "generation": "generation:parity",
                "rect": { "x": -15.0, "y": 5.0, "width": 10.0, "height": 10.0 },
                "sources": [{ "frameId": f_left.frame_id }],
                "output": { "format": "bgra" }
            }),
            &cache,
            ScreenshotLimits::default(),
        )
        .unwrap();
        assert_eq!((fast_bgra.width, fast_bgra.height), (20, 20));
        let (bgra_fmt, bgra_raw) = fast_bgra.raw_pixels.unwrap();
        assert_eq!(bgra_fmt, RawPixelFormat::Bgra8);
        assert_eq!(bgra_raw.len(), 20 * 20 * 4);

        let loupe = read_cached_frame(
            json!({
                "frameId": f_left.frame_id,
                "pixelFormat": "rgba",
                "pixelRect": { "x": 10, "y": 10, "width": 4, "height": 4 }
            }),
            &cache,
            ScreenshotLimits::default(),
        )
        .unwrap();
        assert_eq!((loupe.width, loupe.height, loupe.stride), (4, 4, 16));
        assert_eq!(&loupe.bytes[0..4], &[60, 60, 200, 255]);
    }
}
