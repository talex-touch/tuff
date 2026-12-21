package com.talextouch.tuff.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/**
 * Native Capacitor bridge for Tuff Mobile Companion on Android (L075, L085, L092-L094).
 *
 * Bridges:
 * - BiometricPrompt (fingerprint / face / device credential) for high-risk approvals
 * - Ongoing Foreground progress notification channel for active desktop agent runs
 * - SharedPreferences widget snapshot sync for TuffCompanionWidget
 * - NsdManager `_tuff-companion._tcp.` LAN discovery
 * - ACTION_SEND / ACTION_SEND_MULTIPLE share intake queue
 */
@CapacitorPlugin(name = "TuffCompanion")
class TuffCompanionPlugin : Plugin() {

    companion object {
        private const val PREFS_NAME = "tuff_mobile_companion_prefs"
        private const val WIDGET_SNAPSHOT_KEY = "widget_snapshot_v1"
        private const val CHANNEL_ID = "tuff_live_agent_progress"
        private const val NOTIFICATION_ID = 43120
        private val pendingShares = mutableListOf<JSObject>()

        fun recordIncomingShareIntent(intent: Intent?) {
            if (intent == null) return
            val action = intent.action ?: return
            if (action == Intent.ACTION_SEND) {
                val item = JSObject()
                intent.getStringExtra(Intent.EXTRA_TEXT)?.let { item.put("text", it) }
                intent.type?.let { item.put("mimeType", it) }
                pendingShares.add(item)
            }
        }
    }

    @PluginMethod
    fun authenticateBiometric(call: PluginCall) {
        val reason = call.getString("reason") ?: "Confirm high-risk desktop action"
        val hostActivity = activity as? FragmentActivity
        if (hostActivity == null) {
            call.resolve(JSObject().put("verified", false).put("method", "none"))
            return
        }

        val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
        val canAuth = BiometricManager.from(context).canAuthenticate(authenticators)
        if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
            call.resolve(JSObject().put("verified", false).put("method", "none"))
            return
        }

        hostActivity.runOnUiThread {
            val executor = ContextCompat.getMainExecutor(context)
            val prompt = BiometricPrompt(hostActivity, executor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    call.resolve(
                        JSObject()
                            .put("verified", true)
                            .put("method", "android_biometric")
                            .put("verifiedAt", System.currentTimeMillis())
                    )
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    call.resolve(
                        JSObject()
                            .put("verified", false)
                            .put("method", "android_biometric")
                            .put("reason", errString.toString())
                    )
                }
            })

            val promptInfo = BiometricPrompt.PromptInfo.Builder()
                .setTitle("Tuff Security Gate")
                .setSubtitle(reason)
                .setAllowedAuthenticators(authenticators)
                .build()
            prompt.authenticate(promptInfo)
        }
    }

    @PluginMethod
    fun updateLiveActivity(call: PluginCall) {
        val hostName = call.getString("hostName") ?: "Tuff Desktop"
        val workers = call.getInt("activeWorkerCount") ?: 0
        val pending = call.getInt("pendingInboxCount") ?: 0
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Tuff Agent Progress",
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(channel)
        }

        val targetUri = if (pending > 0) "tuff://action/inbox" else "tuff://action/pulse"
        val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse(targetUri))
        val pendingIntent = PendingIntent.getActivity(
            context,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle(hostName)
            .setContentText("$workers active · $pending pending approvals")
            .setOngoing(workers > 0 || pending > 0)
            .setOnlyAlertOnce(true)
            .setContentIntent(pendingIntent)
            .build()

        nm.notify(NOTIFICATION_ID, notification)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun endLiveActivity(call: PluginCall) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(NOTIFICATION_ID)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun syncWidgetSnapshot(call: PluginCall) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val payload = JSONObject()
            .put("hostName", call.getString("hostName") ?: "Tuff Desktop")
            .put("connected", call.getBoolean("connected") ?: false)
            .put("activeWorkerCount", call.getInt("activeWorkerCount") ?: 0)
            .put("pendingInboxCount", call.getInt("pendingInboxCount") ?: 0)
            .put("updatedAt", System.currentTimeMillis())
        prefs.edit().putString(WIDGET_SNAPSHOT_KEY, payload.toString()).apply()
        TuffCompanionWidget.requestRefresh(context)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun discoverLanHosts(call: PluginCall) {
        val timeoutMs = (call.getInt("timeoutMs") ?: 1500).coerceIn(400, 5000).toLong()
        val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager
        if (nsd == null) {
            call.resolve(JSObject().put("hosts", JSArray()))
            return
        }

        val found = JSArray()
        val seenUrls = mutableSetOf<String>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}
            override fun onServiceFound(service: NsdServiceInfo) {
                nsd.resolveService(service, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                    override fun onServiceResolved(resolved: NsdServiceInfo) {
                        val hostAddr = resolved.host?.hostAddress ?: return
                        val url = "ws://$hostAddr:${resolved.port}/companion"
                        if (seenUrls.add(url)) {
                            found.put(
                                JSObject()
                                    .put("hostId", "")
                                    .put("hostName", resolved.serviceName)
                                    .put("lanUrl", url)
                                    .put("port", resolved.port)
                            )
                        }
                    }
                })
            }

            override fun onServiceLost(service: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }

        try {
            nsd.discoverServices("_tuff-companion._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) {
            call.resolve(JSObject().put("hosts", found))
            return
        }

        Handler(Looper.getMainLooper()).postDelayed({
            try {
                nsd.stopServiceDiscovery(listener)
            } catch (e: Exception) {
                android.util.Log.d("TuffCompanion", "stopServiceDiscovery skipped: ${e.message}")
            }
            call.resolve(JSObject().put("hosts", found))
        }, timeoutMs)
    }

    @PluginMethod
    fun consumePendingShareItems(call: PluginCall) {
        val out = JSArray()
        for (item in pendingShares) {
            out.put(item)
        }
        pendingShares.clear()
        call.resolve(JSObject().put("items", out))
    }
}
