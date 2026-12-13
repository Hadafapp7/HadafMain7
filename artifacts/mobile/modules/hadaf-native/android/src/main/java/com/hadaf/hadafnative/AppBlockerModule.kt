package com.hadaf.hadafnative

import android.content.Context

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.auth.api.identity.GetPhoneNumberHintIntentRequest
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status

import android.telephony.TelephonyManager

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import androidx.core.app.NotificationCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import android.content.pm.PackageManager

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * AppBlockerModule — manages the list of blocked package names and controls
 * the HadafAccessibilityService session state.
 *
 * The actual blocking happens inside HadafAccessibilityService, which runs as
 * a background Accessibility Service. This module:
 *   1. Starts / stops a focus session (writes state to SharedPreferences)
 *   2. Adds / removes packages from the blocked list
 *   3. Checks whether Accessibility Service permission is granted
 *   4. Opens the Accessibility Settings screen for the user to enable it
 *   5. Checks / requests the SYSTEM_ALERT_WINDOW permission (overlay)
 */
class AppBlockerModule : Module() {
  companion object {
    const val PHONE_HINT_REQUEST_CODE = 4202
    const val SMS_CONSENT_REQUEST_CODE = 4203
    const val PREFS_NAME      = "HadafBlocker"
    const val KEY_ACTIVE      = "sessionActive"
    const val KEY_BLOCKED     = "blockedPackages"
    const val KEY_SESSION_END = "sessionEndMs"
    // Dedicated Goal Session state (strictly separate from Focus Session!)
    const val KEY_GOAL_ACTIVE   = "goalSessionActive"
    const val KEY_GOAL_BLOCKED  = "goalBlockedPackages"
    const val KEY_GOAL_END      = "goalSessionEndMs"
    const val KEY_GOAL_TITLE    = "goalSessionTitle"
    const val KEY_SCREENTIME_WARNED_DAY = "screenTimeWarnedDayStr"
    const val KEY_CUSTOM_PENALTY_PACKAGES = "customPenaltyPackages"
    const val KEY_LAST_GOAL_COMPLETE_NOTIF_MS = "lastGoalCompleteNotifMs"
    const val KEY_LAST_FOCUS_COMPLETE_NOTIF_MS = "lastFocusCompleteNotifMs"
    // JSON array of upcoming blocking windows, e.g. [{"start":1700000000000,"end":1700003600000,"pkgs":["com.instagram.android"]}]
    // Written by JS (goal schedules) and enforced by HadafAccessibilityService even if the app process is dead.
    const val KEY_SCHEDULED   = "scheduledBlocks"
    // Penalty timer & DoomScore persistence keys
    const val KEY_PENALTY_ACTIVE        = "penaltyActive"
    const val KEY_PENALTY_END           = "penaltyEndMs"
    const val KEY_PENALTY_BLOCKED       = "penaltyBlockedPackages"
    const val KEY_PENALTY_DURATION_MINS = "penaltyDurationMins"
    const val KEY_PENALTY_REASON        = "penaltyReason"
    const val KEY_PENALTY_TITLE         = "penaltyTitle"
    const val KEY_DOOM_STRIKES          = "doomPenaltyStrikes"
    const val KEY_FORFEIT_STRIKES       = "forfeitPenaltyStrikes"
    const val KEY_DOOM_SCORE            = "liveDoomScoreFloat"
    const val KEY_DOOM_TARGET           = "liveDoomTarget"
    const val KEY_DAILY_SCREENTIME_MINS   = "dailyScreenTimeMins"
    const val KEY_DAILY_SCREENTIME_TARGET = "dailyScreenTimeTargetMins"
    const val KEY_DOOM_LAST_TICK        = "liveDoomLastTickMs"
    const val KEY_DOOM_DAY              = "liveDoomDayStr"
    const val KEY_PENALTY_IS_COOLDOWN   = "penaltyIsCoolDown"
    const val KEY_PENDING_COMPLETED     = "pendingCompletedSession"
    private var activeAlarmRingtone: Ringtone? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var timerRunnable: Runnable? = null
    private var timerEndMs: Long = 0L
    private var timerTotalDurationLabel: String = ""
    private var cachedHourglassBitmap: Bitmap? = null

    fun getHourglassBitmap(): Bitmap {
      cachedHourglassBitmap?.let { return it }
      val size = 128
      val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(bmp)

      // Rounded purple-indigo circle background matching the screenshot
      val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFF5B5CEB.toInt()
        style = Paint.Style.FILL
      }
      canvas.drawRoundRect(RectF(0f, 0f, size.toFloat(), size.toFloat()), 44f, 44f, bgPaint)

      // White hourglass icon in the center
      val fgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFFFFFFF.toInt()
        style = Paint.Style.FILL
      }
      val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFFFFFFF.toInt()
        style = Paint.Style.STROKE
        strokeWidth = 7f
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
      }

      // Top and bottom horizontal bars
      canvas.drawLine(36f, 28f, 92f, 28f, strokePaint)
      canvas.drawLine(36f, 100f, 92f, 100f, strokePaint)

      // Upper triangle of hourglass
      val topPath = Path().apply {
        moveTo(40f, 32f)
        lineTo(88f, 32f)
        lineTo(64f, 64f)
        close()
      }
      canvas.drawPath(topPath, fgPaint)

      // Lower triangle of hourglass
      val botPath = Path().apply {
        moveTo(64f, 64f)
        lineTo(88f, 96f)
        lineTo(40f, 96f)
        close()
      }
      canvas.drawPath(botPath, fgPaint)

      cachedHourglassBitmap = bmp
      return bmp
    }

    fun formatDurationShort(totalSecs: Int): String {
      val h = totalSecs / 3600
      val m = (totalSecs % 3600) / 60
      val s = totalSecs % 60
      return when {
        h > 0 && m > 0 -> "${h} h ${m} m"
        h > 0 -> "${h} h"
        m > 0 -> "${m} m"
        else -> "${s} s"
      }
    }

    fun getStatusBarSmallIcon(ctx: Context): Int {
      val resId = ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName)
      if (resId != 0) return resId
      val appIcon = ctx.applicationInfo.icon
      return if (appIcon != 0) appIcon else android.R.drawable.ic_lock_idle_alarm
    }

    fun getAppLogoLargeIcon(ctx: Context): Bitmap? {
      return try {
        val appIcon = ctx.applicationInfo.icon
        if (appIcon != 0) {
          android.graphics.BitmapFactory.decodeResource(ctx.resources, appIcon)
        } else null
      } catch (_: Exception) {
        null
      }
    }
  }

  private fun prefs(ctx: Context) =
    ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("HadafAppBlocker")

    // ── Permission checks ──────────────────────────────────────────────────

    Function("hasAccessibilityPermission") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        false
      } else {
        HadafAccessibilityService.isEnabled(ctx)
      }
    }

    Function("openAccessibilitySettings") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
          flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        ctx.startActivity(intent)
      }
      Unit
    }

    Function("hasOverlayPermission") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
        true
      } else {
        val ctx = appContext.reactContext
        if (ctx == null) {
          false
        } else {
          Settings.canDrawOverlays(ctx)
        }
      }
    }

    Function("openOverlaySettings") {
      val ctx = appContext.reactContext
      if (ctx != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val intent = Intent(
          Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
          Uri.parse("package:${ctx.packageName}")
        ).apply { flags = Intent.FLAG_ACTIVITY_NEW_TASK }
        ctx.startActivity(intent)
      }
      Unit
    }

    // ── Session management ─────────────────────────────────────────────────

    /**
     * Start a focus session.
     * @param packageNames  list of package names to block
     * @param durationMinutes  session length in minutes
     */
    Function("startSession") { packageNames: List<String>, durationMinutes: Int ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val endMs = System.currentTimeMillis() + durationMinutes * 60_000L
        val pkgSet = HashSet<String>(packageNames)
        prefs(ctx).edit()
          .remove(KEY_BLOCKED)
          .commit()
        prefs(ctx).edit()
          .putBoolean(KEY_ACTIVE, true)
          .putStringSet(KEY_BLOCKED, pkgSet)
          .putLong(KEY_SESSION_END, endMs)
          .commit()
        HadafAccessibilityService.instance?.onSessionStarted(pkgSet, endMs)
      }
      Unit
    }

    Function("startSessionWithEndMs") { packageNames: List<String>, endMsDouble: Double ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val endMs = endMsDouble.toLong().coerceAtLeast(System.currentTimeMillis() + 5_000L)
        val pkgSet = HashSet<String>(packageNames)
        prefs(ctx).edit().remove(KEY_BLOCKED).commit()
        prefs(ctx).edit()
          .putBoolean(KEY_ACTIVE, true)
          .putStringSet(KEY_BLOCKED, pkgSet)
          .putLong(KEY_SESSION_END, endMs)
          .commit()
        HadafAccessibilityService.instance?.onSessionStarted(pkgSet, endMs)
      }
      Unit
    }

    Function("stopSession") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        prefs(ctx).edit()
          .putBoolean(KEY_ACTIVE, false)
          .remove(KEY_BLOCKED)
          .putLong(KEY_SESSION_END, 0L)
          .commit()
        HadafAccessibilityService.instance?.onSessionStopped()
      }
      Unit
    }

    // ── Dedicated Goal Session management (strictly separate from Focus Session!) ──
    Function("startGoalSession") { packageNames: List<String>, durationMinutes: Int, goalTitle: String ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val safeMins = durationMinutes.coerceAtLeast(1)
        val endMs = System.currentTimeMillis() + safeMins * 60_000L
        val pkgSet = HashSet<String>(packageNames)
        prefs(ctx).edit()
          .remove(KEY_GOAL_BLOCKED)
          .commit()
        prefs(ctx).edit()
          .putBoolean(KEY_GOAL_ACTIVE, true)
          .putStringSet(KEY_GOAL_BLOCKED, pkgSet)
          .putLong(KEY_GOAL_END, endMs)
          .putString(KEY_GOAL_TITLE, goalTitle.ifEmpty { "Goal Session" })
          .commit()
        HadafAccessibilityService.instance?.onGoalSessionStarted(pkgSet, endMs, goalTitle.ifEmpty { "Goal Session" })
        HadafNotificationListenerService.instance?.purgeBlockedNotifications()
      }
      Unit
    }

    Function("startGoalSessionWithEndMs") { packageNames: List<String>, endMsDouble: Double, goalTitle: String ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val endMs = endMsDouble.toLong().coerceAtLeast(System.currentTimeMillis() + 5_000L)
        val pkgSet = HashSet<String>(packageNames)
        prefs(ctx).edit().remove(KEY_GOAL_BLOCKED).commit()
        prefs(ctx).edit()
          .putBoolean(KEY_GOAL_ACTIVE, true)
          .putStringSet(KEY_GOAL_BLOCKED, pkgSet)
          .putLong(KEY_GOAL_END, endMs)
          .putString(KEY_GOAL_TITLE, goalTitle.ifEmpty { "Goal Session" })
          .commit()
        HadafAccessibilityService.instance?.onGoalSessionStarted(pkgSet, endMs, goalTitle.ifEmpty { "Goal Session" })
        HadafNotificationListenerService.instance?.purgeBlockedNotifications()
      }
      Unit
    }

    Function("setCustomPenaltyPackages") { packageNames: List<String> ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val clean = HashSet<String>(packageNames.filter { it.isNotBlank() && !HadafAccessibilityService.WHATSAPP_PACKAGES.contains(it) })
        prefs(ctx).edit().putStringSet(KEY_CUSTOM_PENALTY_PACKAGES, clean).apply()
      }
      Unit
    }

    Function("stopGoalSession") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        prefs(ctx).edit()
          .putBoolean(KEY_GOAL_ACTIVE, false)
          .remove(KEY_GOAL_BLOCKED)
          .putLong(KEY_GOAL_END, 0L)
          .remove(KEY_GOAL_TITLE)
          .commit()
        HadafAccessibilityService.instance?.onGoalSessionStopped()
      }
      Unit
    }

    Function("isGoalSessionActive") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        false
      } else {
        val p = prefs(ctx)
        val now = System.currentTimeMillis()
        val active = p.getBoolean(KEY_GOAL_ACTIVE, false)
        val end = p.getLong(KEY_GOAL_END, 0L)
        if (active && end > now) {
          true
        } else {
          // Also check if a background scheduled goal window is active right now
          HadafAccessibilityService.instance?.hasActiveScheduledGoalWindowNow(now) ?: false
        }
      }
    }

    Function("isSessionActive") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        false
      } else {
        val p = prefs(ctx)
        val active = p.getBoolean(KEY_ACTIVE, false)
        val endMs  = p.getLong(KEY_SESSION_END, 0L)
        active && System.currentTimeMillis() < endMs
      }
    }

    Function("requestNotificationPermission") {
      if (Build.VERSION.SDK_INT >= 33) {
        val activity = appContext.currentActivity
        if (activity != null) {
          val perm = "android.permission.POST_NOTIFICATIONS"
          if (ContextCompat.checkSelfPermission(activity, perm) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(activity, arrayOf(perm), 101)
          }
        }
      }
      Unit
    }

    Function("showNotification") { title: String, body: String, sticky: Boolean, secondsRemaining: Int ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channelId = "hadaf_live_timer_channel_v3"
        
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val channel = NotificationChannel(
            channelId,
            "Hadaf Live Timer",
            NotificationManager.IMPORTANCE_LOW
          ).apply {
            description = "Displays the live countdown timer for Focus and Goal sessions"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
          }
          manager.createNotificationChannel(channel)
        }
        
        val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
          flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
          ctx,
          0,
          launchIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val safeSeconds = if (secondsRemaining > 0) secondsRemaining else 0

        if (!sticky || safeSeconds <= 0) {
          val alertChannelId = "hadaf_focus_channel_v2"
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val alertChannel = NotificationChannel(
              alertChannelId,
              "Hadaf Alerts",
              NotificationManager.IMPORTANCE_HIGH
            )
            manager.createNotificationChannel(alertChannel)
          }
          val smallIcon = getStatusBarSmallIcon(ctx)
          val largeLogo = getAppLogoLargeIcon(ctx)
          val builder = NotificationCompat.Builder(ctx, alertChannelId)
            .setSmallIcon(smallIcon)
            .apply { if (largeLogo != null) setLargeIcon(largeLogo) }
            .setContentTitle(if (title.isNotEmpty()) title else "Hadaf")
            .setContentText(body)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
          manager.notify(998, builder.build())
          return@Function Unit
        }

        // Single-Source-of-Truth Guard:
        // When HadafAccessibilityService is running, it ALREADY owns the single pinned timer notification
        // (notifId = 999) synced to the exact sessionEndMs / goalEndMs / penaltyEndMs.
        // Never run a competing second timer runnable that causes flicker / two switching timers!
        val svc = HadafAccessibilityService.instance
        if (svc != null && svc.hasActiveTimerNow()) {
          timerRunnable?.let { mainHandler.removeCallbacks(it) }
          timerRunnable = null
          timerEndMs = 0L
          return@Function Unit
        }

        val candidateEndMs = System.currentTimeMillis() + (safeSeconds * 1000L)
        if (timerEndMs == 0L || kotlin.math.abs(candidateEndMs - timerEndMs) > 3500L) {
          timerEndMs = candidateEndMs
          timerTotalDurationLabel = if (body.matches(Regex("^\\d+\\s*(h|hr|hrs|m|min|mins|s|sec).*"))) {
            body
          } else {
            formatDurationShort(safeSeconds)
          }
        }
        val sessionLabel = when {
          title.contains("goal", ignoreCase = true) -> "Goal Session"
          title.contains("cool", ignoreCase = true) -> "Cool Down"
          title.contains("penalty", ignoreCase = true) -> "Penalty"
          else -> "Focus Session"
        }

        timerRunnable?.let { mainHandler.removeCallbacks(it) }

        val tickRunnable = object : Runnable {
          override fun run() {
            val now = System.currentTimeMillis()
            val remSecs = kotlin.math.ceil((timerEndMs - now).coerceAtLeast(0L) / 1000.0).toInt()
            if (remSecs <= 0) {
              manager.cancel(999)
              timerEndMs = 0L
              return
            }
            val hrs = remSecs / 3600
            val mins = (remSecs % 3600) / 60
            val secs = remSecs % 60
            val timeStr = if (hrs > 0) {
              String.format("%02d:%02d:%02d", hrs, mins, secs)
            } else {
              String.format("%02d:%02d", mins, secs)
            }

            val endClockStr = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(timerEndMs))
            val subLine = "$timerTotalDurationLabel · Ends at $endClockStr"

            val builder = NotificationCompat.Builder(ctx, channelId)
              .setSmallIcon(getStatusBarSmallIcon(ctx))
              .setLargeIcon(getHourglassBitmap())
              .setColor(0xFF5B5CEB.toInt())
              .setContentTitle("$sessionLabel · $timeStr")
              .setContentText(subLine)
              .setPriority(NotificationCompat.PRIORITY_DEFAULT)
              .setCategory(NotificationCompat.CATEGORY_PROGRESS)
              .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
              .setOngoing(true)
              .setAutoCancel(false)
              .setShowWhen(false)
              .setOnlyAlertOnce(true)
              .setSound(null)
              .setDefaults(0)
              .setContentIntent(pendingIntent)

            manager.notify(999, builder.build())
            mainHandler.postDelayed(this, 1000L)
          }
        }
        timerRunnable = tickRunnable
        tickRunnable.run()
      }
      Unit
    }

    Function("playCompletionAlarm") { title: String, body: String ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val now = System.currentTimeMillis()
        val isGoalAlert = title.contains("goal", ignoreCase = true)
        val dedupKey = if (isGoalAlert) KEY_LAST_GOAL_COMPLETE_NOTIF_MS else KEY_LAST_FOCUS_COMPLETE_NOTIF_MS
        val lastMs = prefs(ctx).getLong(dedupKey, 0L)
        // Deduplicate: strictly ONE completion notification (never double-fire with HadafAccessibilityService!)
        if (now - lastMs < 15_000L) {
          return@Function Unit
        }
        prefs(ctx).edit().putLong(dedupKey, now).apply()
        // Vibrate strictly 3 times on completion
        HadafAccessibilityService.vibrateTriple(ctx)
        try {
          activeAlarmRingtone?.stop()
        } catch (_: Exception) {}

        val alarmUri: Uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)

        try {
          val ringtone = RingtoneManager.getRingtone(ctx, alarmUri)
          if (ringtone != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
              ringtone.audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            }
            activeAlarmRingtone = ringtone
            ringtone.play()
            // Automatically stop the alarm sound after 6 seconds so it doesn't ring forever
            Handler(Looper.getMainLooper()).postDelayed({
              try {
                if (activeAlarmRingtone == ringtone && ringtone.isPlaying) {
                  ringtone.stop()
                }
              } catch (_: Exception) {}
            }, 6000L)
          }
        } catch (_: Exception) {}

        // Post ONE high-priority completion notification (vibration already delivered strictly 3x above)
        try {
          val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
          val alarmChannelId = "hadaf_alarm_channel_v2"
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
              alarmChannelId,
              "Hadaf Session Complete Alarm",
              NotificationManager.IMPORTANCE_HIGH
            ).apply {
              description = "Plays default alarm sound when a Focus or Goal session completes"
              enableVibration(false)
              val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
              setSound(alarmUri, attrs)
              lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
            }
            manager.createNotificationChannel(channel)
          }

          val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
          }
          val pendingIntent = PendingIntent.getActivity(
            ctx,
            1,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
          )
          val smallIcon = getStatusBarSmallIcon(ctx)
          val largeLogo = getAppLogoLargeIcon(ctx)

          val notif = NotificationCompat.Builder(ctx, alarmChannelId)
            .setSmallIcon(smallIcon)
            .apply { if (largeLogo != null) setLargeIcon(largeLogo) }
            .setContentTitle(if (title.isNotEmpty()) title else "Session Completed ⏰")
            .setContentText(if (body.isNotEmpty()) body else "Your timer is complete!")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setSound(alarmUri)
            .setVibrate(longArrayOf(0L))
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

          manager.notify(1001, notif)
        } catch (_: Exception) {}
      }
      Unit
    }

    Function("stopCompletionAlarm") {
      try {
        activeAlarmRingtone?.stop()
        activeAlarmRingtone = null
      } catch (_: Exception) {}
      Unit
    }

    Function("dismissNotification") {
      timerRunnable?.let { mainHandler.removeCallbacks(it) }
      timerRunnable = null
      timerEndMs = 0L
      val ctx = appContext.reactContext
      if (ctx != null) {
        val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.cancel(999)
      }
      Unit
    }

    Function("getDevicePhoneNumber") {
      val ctx = appContext.reactContext
      var num = ""
      if (ctx != null) {
        try {
          val tMgr = ctx.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
          num = tMgr.line1Number ?: ""
        } catch (e: Exception) {
          // ignore
        }
      }
      num
    }

    Function("requestPhoneNumberHint") {
      val activity = appContext.currentActivity ?: return@Function false
      val request = GetPhoneNumberHintIntentRequest.builder().build()
      
      Identity.getSignInClient(activity)
        .getPhoneNumberHintIntent(request)
        .addOnSuccessListener { pendingIntent ->
          try {
            activity.startIntentSenderForResult(
              pendingIntent.intentSender,
              PHONE_HINT_REQUEST_CODE,
              null, 0, 0, 0
            )
          } catch (e: Exception) {
            // ignore
          }
        }
      true
    }

    Events("onPhoneNumberFetched", "onSmsOtpReceived")

    Function("startSmsOtpListener") {
      val activity = appContext.currentActivity ?: return@Function false
      val ctx = appContext.reactContext ?: return@Function false
      unregisterSmsConsentReceiver(ctx)

      val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
          if (intent?.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
          val extras = intent.extras ?: return
          @Suppress("DEPRECATION")
          val status = extras.get(SmsRetriever.EXTRA_STATUS) as? Status ?: return
          if (status.statusCode == CommonStatusCodes.SUCCESS) {
            @Suppress("DEPRECATION")
            val consentIntent = extras.getParcelable<Intent>(SmsRetriever.EXTRA_CONSENT_INTENT)
            if (consentIntent != null) {
              try {
                appContext.currentActivity?.startActivityForResult(consentIntent, SMS_CONSENT_REQUEST_CODE)
              } catch (_: Exception) {}
            }
          }
        }
      }
      smsConsentReceiver = receiver
      val filter = IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          ctx.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
        } else {
          @Suppress("UnspecifiedRegisterReceiverFlag")
          ctx.registerReceiver(receiver, filter)
        }
      } catch (_: Exception) {}

      try {
        // null sender = works with ANY SMS sender (Twilio Verify, Indian DLT shortcodes like 56161703, AWS SNS, etc.)
        SmsRetriever.getClient(activity).startSmsUserConsent(null)
        true
      } catch (_: Exception) {
        false
      }
    }

    Function("stopSmsOtpListener") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        unregisterSmsConsentReceiver(ctx)
      }
      Unit
    }

    OnActivityResult { _, payload ->
      val requestCode = payload.requestCode
      val resultCode = payload.resultCode
      val data = payload.data
      if (requestCode == PHONE_HINT_REQUEST_CODE && resultCode == Activity.RESULT_OK && data != null) {
        try {
          val ctx = appContext.reactContext
          if (ctx != null) {
            val phoneNumber = Identity.getSignInClient(ctx).getPhoneNumberFromIntent(data)
            sendEvent("onPhoneNumberFetched", mapOf("phoneNumber" to phoneNumber))
          }
        } catch (e: Exception) {
          // ignore
        }
      } else if (requestCode == SMS_CONSENT_REQUEST_CODE && resultCode == Activity.RESULT_OK && data != null) {
        try {
          val message = data.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE) ?: ""
          val match = Regex("\\b(\\d{6})\\b").find(message)
          val code = match?.groupValues?.get(1) ?: ""
          if (code.length == 6) {
            sendEvent("onSmsOtpReceived", mapOf("otp" to code, "message" to message))
          }
        } catch (_: Exception) {}
      }
    }

    // ── Scheduled blocking windows (goals) ─────────────────────────────────

    /** Replace the whole list of scheduled blocking windows (JSON array string). */
    Function("setScheduledBlocks") { json: String ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        prefs(ctx).edit().putString(KEY_SCHEDULED, json).apply()
      }
      Unit
    }

    Function("clearScheduledBlocks") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        prefs(ctx).edit().remove(KEY_SCHEDULED).apply()
      }
      Unit
    }

    Function("getScheduledBlocks") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        "[]"
      } else {
        prefs(ctx).getString(KEY_SCHEDULED, "[]") ?: "[]"
      }
    }

    Function("getBlockedPackages") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        emptyList<String>()
      } else {
        prefs(ctx).getStringSet(KEY_BLOCKED, emptySet<String>())?.toList() ?: emptyList<String>()
      }
    }

    // ── Notification Listener (blocks notifications from blocked apps) ─────
    Function("hasNotificationListenerPermission") {
      val ctx = appContext.reactContext
      if (ctx == null) false else HadafNotificationListenerService.isEnabled(ctx)
    }

    Function("openNotificationListenerSettings") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
          flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        ctx.startActivity(intent)
      }
      Unit
    }

    // ── Penalty Timer & Live DoomScore Bridge ──────────────────────────────
    Function("startPenalty") { packageNames: List<String>, durationMinutes: Int, reason: String, title: String ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val safeMins = durationMinutes.coerceAtLeast(1)
        val endMs = System.currentTimeMillis() + safeMins * 60_000L
        val pkgSet = if (packageNames.isEmpty()) {
          HashSet(HadafAccessibilityService.getCoolDownBlockedPackages(ctx))
        } else {
          val merged = HashSet(HadafAccessibilityService.getCoolDownBlockedPackages(ctx))
          merged.addAll(packageNames)
          merged.removeAll(HadafAccessibilityService.WHATSAPP_PACKAGES)
          merged
        }
        prefs(ctx).edit()
          .putBoolean(KEY_PENALTY_ACTIVE, true)
          .putLong(KEY_PENALTY_END, endMs)
          .putStringSet(KEY_PENALTY_BLOCKED, pkgSet)
          .putInt(KEY_PENALTY_DURATION_MINS, safeMins)
          .putString(KEY_PENALTY_REASON, reason)
          .putString(KEY_PENALTY_TITLE, if (title.isNotEmpty()) title else "PENALTY")
          .commit()
        HadafAccessibilityService.instance?.onPenaltyStarted(pkgSet, endMs)
        HadafNotificationListenerService.instance?.purgeBlockedNotifications()
      }
      Unit
    }

    Function("recordForfeitAndStartPenalty") { reason: String ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        mapOf("durationMinutes" to 30, "endMs" to 0L, "strikes" to 1)
      } else {
        val p = prefs(ctx)
        val prevStrikes = p.getInt(KEY_FORFEIT_STRIKES, 0)
        // 1st forfeit = 30 mins; 2nd = 35 mins (+5m each repeat)
        val durationMins = 30 + prevStrikes * 5
        val nextStrikes = prevStrikes + 1
        val endMs = System.currentTimeMillis() + durationMins * 60_000L
        val pkgSet = HashSet(HadafAccessibilityService.getCoolDownBlockedPackages(ctx))
        p.edit()
          .putInt(KEY_FORFEIT_STRIKES, nextStrikes)
          .putBoolean(KEY_PENALTY_ACTIVE, true)
          .putBoolean(KEY_PENALTY_IS_COOLDOWN, false)
          .putLong(KEY_PENALTY_END, endMs)
          .putStringSet(KEY_PENALTY_BLOCKED, pkgSet)
          .putInt(KEY_PENALTY_DURATION_MINS, durationMins)
          .putString(KEY_PENALTY_REASON, reason.ifEmpty { "Session forfeited — Social media locked" })
          .putString(KEY_PENALTY_TITLE, "PENALTY")
          .commit()
        HadafAccessibilityService.instance?.onPenaltyStarted(pkgSet, endMs)
        HadafNotificationListenerService.instance?.purgeBlockedNotifications()
        mapOf("durationMinutes" to durationMins, "endMs" to endMs, "strikes" to nextStrikes)
      }
    }

    Function("getPenaltyStatus") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        mapOf("active" to false, "remainingMs" to 0L, "endMs" to 0L, "durationMinutes" to 0, "reason" to "", "title" to "PENALTY", "doomStrikes" to 0, "forfeitStrikes" to 0)
      } else {
        val p = prefs(ctx)
        val active = p.getBoolean(KEY_PENALTY_ACTIVE, false)
        val endMs = p.getLong(KEY_PENALTY_END, 0L)
        val now = System.currentTimeMillis()
        val isLive = active && endMs > now
        if (active && !isLive) {
          p.edit().putBoolean(KEY_PENALTY_ACTIVE, false).apply()
        }
        mapOf(
          "active" to isLive,
          "remainingMs" to if (isLive) (endMs - now) else 0L,
          "endMs" to if (isLive) endMs else 0L,
          "durationMinutes" to p.getInt(KEY_PENALTY_DURATION_MINS, 0),
          "reason" to (p.getString(KEY_PENALTY_REASON, "") ?: ""),
          "title" to (p.getString(KEY_PENALTY_TITLE, "PENALTY") ?: "PENALTY"),
          "doomStrikes" to p.getInt(KEY_DOOM_STRIKES, 0),
          "forfeitStrikes" to p.getInt(KEY_FORFEIT_STRIKES, 0)
        )
      }
    }

    Function("getLiveDoomScore") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        mapOf("score" to 0, "target" to 60, "doomStrikes" to 0, "forfeitStrikes" to 0)
      } else {
        ensureFreshDay(ctx)
        val p = prefs(ctx)
        val score = kotlin.math.round(p.getFloat(KEY_DOOM_SCORE, 0f)).toInt().coerceIn(0, 100)
        val target = p.getInt(KEY_DOOM_TARGET, 60).coerceIn(10, 90)
        mapOf(
          "score" to score,
          "target" to target,
          "doomStrikes" to p.getInt(KEY_DOOM_STRIKES, 0),
          "forfeitStrikes" to p.getInt(KEY_FORFEIT_STRIKES, 0)
        )
      }
    }

    Function("setDoomScoreTarget") { target: Int ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val clamped = target.coerceIn(10, 90)
        prefs(ctx).edit().putInt(KEY_DOOM_TARGET, clamped).apply()
        HadafAccessibilityService.instance?.updateDoomTarget(clamped)
      }
      Unit
    }

    Function("syncInitialDoomScore") { score: Int ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        ensureFreshDay(ctx)
        val p = prefs(ctx)
        val current = p.getFloat(KEY_DOOM_SCORE, 0f)
        val clamped = score.coerceIn(0, 100).toFloat()
        // Monotonic: only raise native score if JS detected higher initial social usage today
        if (clamped > current) {
          p.edit().putFloat(KEY_DOOM_SCORE, clamped).apply()
          HadafAccessibilityService.instance?.syncDoomScoreFloor(clamped)
        }
      }
      Unit
    }

    Function("resetDoomScoreForNewUser") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        prefs(ctx).edit()
          .putString(KEY_DOOM_DAY, todayDateStr())
          .putFloat(KEY_DOOM_SCORE, 0f)
          .putInt(KEY_DOOM_STRIKES, 0)
          .commit()
        HadafAccessibilityService.instance?.resetDoomScoreOnly()
      }
      Unit
    }

    Function("setDailyScreenTimeTarget") { minutes: Int ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val clamped = minutes.coerceIn(30, 300)
        prefs(ctx).edit().putInt(KEY_DAILY_SCREENTIME_TARGET, clamped).apply()
        HadafAccessibilityService.instance?.updateDailyScreenTimeTarget(clamped)
      }
      Unit
    }

    Function("syncDailyScreenTimeMinutes") { minutes: Int ->
      val ctx = appContext.reactContext
      if (ctx != null) {
        val clamped = minutes.coerceAtLeast(0).toFloat()
        prefs(ctx).edit().putFloat(KEY_DAILY_SCREENTIME_MINS, clamped).apply()
        HadafAccessibilityService.instance?.syncDailyScreenTime(clamped)
      }
      Unit
    }

    Function("triggerCoolDownNow") { reason: String ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        mapOf("durationMinutes" to 30, "endMs" to 0L, "strikes" to 1)
      } else {
        val p = prefs(ctx)
        val prevStrikes = p.getInt(KEY_DOOM_STRIKES, 0)
        // Point 11: 1st = 30 mins, 2nd = 1 hour (60m), 3rd+ = 3 hours (180m)
        val durationMins = when {
          prevStrikes == 0 -> 30
          prevStrikes == 1 -> 60
          else -> 180
        }
        val nextStrikes = prevStrikes + 1
        val endMs = System.currentTimeMillis() + durationMins * 60_000L
        val pkgSet = HashSet(HadafAccessibilityService.getCoolDownBlockedPackages(ctx))
        p.edit()
          .putInt(KEY_DOOM_STRIKES, nextStrikes)
          .putBoolean(KEY_PENALTY_ACTIVE, true)
          .putBoolean(KEY_PENALTY_IS_COOLDOWN, true)
          .putLong(KEY_PENALTY_END, endMs)
          .putStringSet(KEY_PENALTY_BLOCKED, pkgSet)
          .putInt(KEY_PENALTY_DURATION_MINS, durationMins)
          .putString(KEY_PENALTY_REASON, reason.ifEmpty { "Daily limit exceeded — Cool Down active" })
          .putString(KEY_PENALTY_TITLE, "COOL DOWN")
          .commit()
        HadafAccessibilityService.instance?.onPenaltyStarted(pkgSet, endMs)
        HadafNotificationListenerService.instance?.purgeBlockedNotifications()
        mapOf("durationMinutes" to durationMins, "endMs" to endMs, "strikes" to nextStrikes)
      }
    }

    Function("vibrateThreeTimes") {
      val ctx = appContext.reactContext
      if (ctx != null) {
        HadafAccessibilityService.vibrateTriple(ctx)
      }
      Unit
    }

    Function("consumePendingCompletedSession") {
      val ctx = appContext.reactContext
      if (ctx == null) {
        false
      } else {
        val p = prefs(ctx)
        val pending = p.getBoolean(KEY_PENDING_COMPLETED, false)
        if (pending) {
          p.edit().putBoolean(KEY_PENDING_COMPLETED, false).apply()
        }
        pending
      }
    }

    // ── Network connectivity check ─────────────────────────────────────────
    Function("isNetworkConnected") {
      val ctx = appContext.reactContext ?: return@Function true
      try {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          val network = cm.activeNetwork ?: return@Function false
          val caps = cm.getNetworkCapabilities(network) ?: return@Function false
          caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
              caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
              caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
              caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
        } else {
          @Suppress("DEPRECATION")
          val info = cm.activeNetworkInfo
          @Suppress("DEPRECATION")
          info != null && info.isConnected
        }
      } catch (_: Exception) {
        true
      }
    }
  }

  private var smsConsentReceiver: BroadcastReceiver? = null

  private fun unregisterSmsConsentReceiver(ctx: Context) {
    smsConsentReceiver?.let { r ->
      try {
        ctx.unregisterReceiver(r)
      } catch (_: Exception) {}
    }
    smsConsentReceiver = null
  }

  private fun todayDateStr(): String {
    return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
  }

  /**
   * Guarantees DoomScore, daily screen time, and daily strikes reset to 0 as soon as a new
   * calendar day begins — even if HadafAccessibilityService was paused or the phone was off overnight.
   */
  private fun ensureFreshDay(ctx: Context): Boolean {
    val p = prefs(ctx)
    val today = todayDateStr()
    val savedDay = p.getString(KEY_DOOM_DAY, null)
    if (savedDay != today) {
      p.edit()
        .putString(KEY_DOOM_DAY, today)
        .putFloat(KEY_DOOM_SCORE, 0f)
        .putInt(KEY_DOOM_STRIKES, 0)
        .putInt(KEY_FORFEIT_STRIKES, 0)
        .putFloat(KEY_DAILY_SCREENTIME_MINS, 0f)
        .commit()
      HadafAccessibilityService.instance?.resetForNewDayNow()
      return true
    }
    return false
  }
}
