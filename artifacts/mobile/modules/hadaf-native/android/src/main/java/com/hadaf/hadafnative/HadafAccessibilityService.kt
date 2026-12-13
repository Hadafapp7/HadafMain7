package com.hadaf.hadafnative

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.AppOpsManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.text.TextUtils
import android.view.accessibility.AccessibilityEvent
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * HadafAccessibilityService
 *
 * Persistent background engine for Hadaf:
 *  1. Enforces Focus Session, Scheduled Goal, and Penalty Timer app blocking (even if Hadaf is removed from recents, offline, or after reboot).
 *  2. Deep-links blocked app attempts directly to the exact active screen:
 *       - Penalty active  -> mobile://penalty
 *       - Focus active    -> mobile://focus
 *       - Goal active     -> mobile://goals
 *  3. Auto-expires Focus Sessions & Penalty Timers on a 1-second background ticker and fires the completion alarm + notification even when Hadaf is closed.
 *  4. Runs the Continuous DoomScore Engine (+1 pt/min while continuously using social media, -0.5 pt/min when off social media).
 *  5. Renders the dynamic Black & White DoomScore Mini-Player ONLY on doomscrolling social media apps.
 *  6. Enforces the 1-minute quit warning (with 3x vibration & duration warning) -> 1h (1st/2nd) or 3h (3rd+) Social Media + Browser Penalty.
 */
class HadafAccessibilityService : AccessibilityService() {

  companion object {
    var instance: HadafAccessibilityService? = null
      private set

    // Doomscrolling social media apps where the Mini-Player appears & DoomScore rises
    val DOOMSCROLL_SOCIAL_PACKAGES = setOf(
      "com.instagram.android",
      "com.snapchat.android",
      "com.google.android.youtube",
      "com.zhiliaoapp.musically",
      "com.ss.android.ugc.trill",
      "com.facebook.katana",
      "com.facebook.lite",
      "com.twitter.android",
      "com.x.android",
      "com.reddit.frontpage",
      "com.instagram.barcelona", // Threads
      "tv.twitch.android.app",
      "com.pinterest",
      "com.discord",
      "in.mohalla.sharechat",
      "in.mohalla.video" // Moj
    )

    // Social media packages EXCEPT WhatsApp (Point 3)
    val ALL_SOCIAL_EXCEPT_WHATSAPP = DOOMSCROLL_SOCIAL_PACKAGES + setOf(
      "org.telegram.messenger",
      "com.linkedin.android"
    )

    // Popular game packages + dynamically detected OS CATEGORY_GAME apps
    val POPULAR_GAME_PACKAGES = setOf(
      "com.pubg.imobile",
      "com.tencent.ig",
      "com.dts.freefireth",
      "com.dts.freefiremax",
      "com.activision.callofduty.shooter",
      "com.roblox.client",
      "com.mojang.minecraftpe",
      "com.supercell.clashofclans",
      "com.supercell.clashroyale",
      "com.supercell.brawlstars",
      "com.ludo.king",
      "com.king.candycrushsaga",
      "com.kiloo.subwaysurf",
      "com.miHoYo.GenshinImpact",
      "com.miniclip.eightballpool",
      "com.mobile.legends",
      "jp.konami.pesam",
      "com.ea.gp.fifamobile"
    )

    val WHATSAPP_PACKAGES = setOf("com.whatsapp", "com.whatsapp.w4b")

    val ALL_BROWSER_PACKAGES = setOf(
      "com.android.chrome",
      "com.brave.browser",
      "org.mozilla.firefox",
      "com.microsoft.emmx",
      "com.opera.browser",
      "com.opera.mini.native",
      "com.sec.android.app.sbrowser",
      "com.duckduckgo.mobile.android",
      "com.kiwibrowser.browser",
      "com.vivaldi.browser",
      "com.UCMobile.intl",
      "com.mi.globalbrowser",
      "com.android.browser"
    )

    /**
     * Unified default Penalty & Cool Down block list:
     *   1. All Social Media apps EXCLUDING WhatsApp
     *   2. All installed Games
     *   3. All installed Web Browsers
     *   4. Any extra high-usage apps the user added via the Weekly Top-Apps suggestion popup
     */
    fun getCoolDownBlockedPackages(ctx: Context): Set<String> {
      val result = HashSet<String>(ALL_SOCIAL_EXCEPT_WHATSAPP)
      result.addAll(POPULAR_GAME_PACKAGES)
      result.addAll(ALL_BROWSER_PACKAGES)

      // Include user-added custom penalty/cooldown apps
      try {
        val prefs = ctx.getSharedPreferences(AppBlockerModule.PREFS_NAME, Context.MODE_PRIVATE)
        val custom = prefs.getStringSet(AppBlockerModule.KEY_CUSTOM_PENALTY_PACKAGES, emptySet())
        if (!custom.isNullOrEmpty()) {
          result.addAll(custom)
        }
      } catch (_: Exception) {}

      try {
        val pm = ctx.packageManager
        // Detect any installed browsers via HTTP intent resolution
        val browserIntent = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"))
        val browserResolves = pm.queryIntentActivities(browserIntent, 0)
        for (ri in browserResolves) {
          val bPkg = ri.activityInfo?.packageName
          if (!bPkg.isNullOrEmpty() && bPkg != ctx.packageName) {
            result.add(bPkg)
          }
        }

        val installed = pm.getInstalledApplications(0)
        for (app in installed) {
          val pkg = app.packageName ?: continue
          if (pkg == ctx.packageName || WHATSAPP_PACKAGES.contains(pkg)) continue
          val lower = pkg.lowercase()
          val isGame = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && app.category == android.content.pm.ApplicationInfo.CATEGORY_GAME) ||
            lower.contains(".game") || lower.contains("games") || lower.contains("pubg") ||
            lower.contains("bgmi") || lower.contains("freefire") || lower.contains("clash")
          val isSocial = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && app.category == android.content.pm.ApplicationInfo.CATEGORY_SOCIAL)
          val isBrowser = lower.contains("browser") || lower.contains("chrome") || lower.contains("firefox") || lower.contains("opera")
          if (isGame || isSocial || isBrowser) {
            result.add(pkg)
          }
        }
      } catch (_: Exception) {}
      result.removeAll(WHATSAPP_PACKAGES)
      result.remove(ctx.packageName)
      return result
    }

    fun vibrateTriple(ctx: Context) {
      try {
        val pattern = longArrayOf(0, 350, 200, 350, 200, 350)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val vm = ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
          vm.defaultVibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
        } else {
          @Suppress("DEPRECATION")
          val v = ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            v.vibrate(VibrationEffect.createWaveform(pattern, -1))
          } else {
            @Suppress("DEPRECATION")
            v.vibrate(pattern, -1)
          }
        }
      } catch (_: Exception) {}
    }

    fun isEnabled(ctx: Context): Boolean {
      val expectedComponent = ComponentName(ctx, HadafAccessibilityService::class.java)
      val enabledServices = Settings.Secure.getString(
        ctx.contentResolver,
        Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
      ) ?: return false
      val colonSplitter = TextUtils.SimpleStringSplitter(':')
      colonSplitter.setString(enabledServices)
      while (colonSplitter.hasNext()) {
        val componentName = ComponentName.unflattenFromString(colonSplitter.next())
        if (componentName != null && componentName == expectedComponent) return true
      }
      return false
    }
  }

  private var blockedPackages: Set<String> = emptySet()
  private var sessionEndMs: Long = 0L
  private var goalBlockedPackages: Set<String> = emptySet()
  private var goalEndMs: Long = 0L
  private var goalTitle: String = "Goal Session"
  private var penaltyBlockedPackages: Set<String> = emptySet()
  private var penaltyEndMs: Long = 0L
  private var lastRedirectMs: Long = 0L

  private var currentForegroundPkg: String = ""
  private var doomScoreFloat: Float = 0f
  private var doomTarget: Int = 60
  private var dailyScreenTimeFloat: Float = 0f
  private var dailyScreenTimeTarget: Int = 180
  private var lastDoomPersistMs: Long = 0L
  private var lastUsageRefreshMs: Long = 0L
  private var lastFgPollMs: Long = 0L
  private var screenTimeWarnedDay: String = ""

  // 1-minute quit warning state
  private var warningActive: Boolean = false
  private var warningDeadlineMs: Long = 0L
  private var warningPenaltyHours: Int = 1

  private lateinit var prefs: SharedPreferences
  private lateinit var miniPlayer: HadafDoomMiniPlayer
  private val mainHandler = Handler(Looper.getMainLooper())
  private val prefChangeListener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
    syncStateFromPrefs()
  }

  private val backgroundTicker = object : Runnable {
    override fun run() {
      try {
        onOneSecondTick()
      } catch (_: Exception) {}
      mainHandler.postDelayed(this, 1000L)
    }
  }

  override fun onCreate() {
    super.onCreate()
    instance = this
    prefs = getSharedPreferences(AppBlockerModule.PREFS_NAME, Context.MODE_PRIVATE)
    prefs.registerOnSharedPreferenceChangeListener(prefChangeListener)
    miniPlayer = HadafDoomMiniPlayer(this) {
      // Tapping the mini-player redirects the user directly into Hadaf!
      lastRedirectMs = 0L
      val now = System.currentTimeMillis()
      val targetUri = when {
        penaltyEndMs > now -> "mobile://penalty"
        goalEndMs > now || hasAnyActiveScheduledWindow(now) -> "mobile://(tabs)/goals"
        sessionEndMs > now -> "mobile://(tabs)/focus"
        else -> "mobile://(tabs)"
      }
      redirectToHadaf(targetUri, now)
    }
    syncStateFromPrefs()
    restoreDoomScoreWithOfflineDecay()
    mainHandler.post(backgroundTicker)
  }

  override fun onServiceConnected() {
    val info = AccessibilityServiceInfo().apply {
      eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                   AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
      feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
      flags = AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
              AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
      notificationTimeout = 50
    }
    serviceInfo = info
    // Immediately sync state & tick once the millisecond Accessibility connects (zero delay!)
    syncStateFromPrefs()
    lastUsageRefreshMs = 0L
    lastFgPollMs = 0L
    mainHandler.post {
      try {
        onOneSecondTick()
      } catch (_: Exception) {}
    }
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    val evType = event?.eventType ?: return
    if (evType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
        evType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) return
    val pkg = event.packageName?.toString() ?: return

    // CRITICAL: Ignore events emitted by our own floating mini-player overlay!
    // Only hide the mini-player when Hadaf's real MainActivity window enters the foreground.
    if (pkg == packageName) {
      val cls = event.className?.toString() ?: ""
      if (evType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
          cls.contains("Activity", ignoreCase = true)) {
        currentForegroundPkg = packageName
        miniPlayer.hide(immediate = true)
      }
      return
    }

    // Ignore transient system UI / keyboard / popup packages so they never overwrite foreground app or flicker the pill
    if (isTransientSystemPkg(pkg)) {
      return
    }

    // Track foreground app on window switches, and also catch social apps resuming via content changes
    if (evType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
        (isDoomscrollApp(pkg) && currentForegroundPkg != pkg)) {
      currentForegroundPkg = pkg
    }

    val now = System.currentTimeMillis()

    // 0) Point 10: Uninstall / Force-Stop protection while ANY timer is active
    //    (Cool Down, Penalty, Goal Session, Focus Session, or Scheduled Goal Window)
    val anyTimerRunning = (penaltyEndMs > now) || (goalEndMs > now) || (sessionEndMs > now) || hasAnyActiveScheduledWindow(now)
    if (anyTimerRunning && isUninstallOrAppInfoAttempt(pkg, event)) {
      miniPlayer.hide(immediate = true)
      try { performGlobalAction(GLOBAL_ACTION_BACK) } catch (_: Exception) {}
      val target = when {
        penaltyEndMs > now -> "mobile://penalty"
        goalEndMs > now || hasAnyActiveScheduledWindow(now) -> "mobile://(tabs)/goals"
        else -> "mobile://(tabs)/focus"
      }
      redirectToHadaf(target, now)
      return
    }

    // 1) Active Penalty / Cool Down Timer (highest priority -> deep link straight to /penalty)
    if (penaltyEndMs > 0L) {
      if (now >= penaltyEndMs) {
        onPenaltyExpired()
      } else if (penaltyBlockedPackages.contains(pkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://penalty", now)
        return
      }
    }

    // 2) Active Goal Session (strictly separate from Focus Session -> deep link straight to /(tabs)/goals)
    if (goalEndMs > 0L) {
      if (now >= goalEndMs) {
        onGoalSessionExpiredInBackground()
      } else if (goalBlockedPackages.contains(pkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/goals", now)
        return
      }
    }

    // 2b) Scheduled Goal Window (-> deep link straight to /(tabs)/goals)
    if (isInScheduledWindow(pkg, now)) {
      miniPlayer.hide(immediate = true)
      redirectToHadaf("mobile://(tabs)/goals", now)
      return
    }

    // 3) Active Focus Session (-> deep link straight to /(tabs)/focus)
    if (sessionEndMs > 0L) {
      if (now >= sessionEndMs) {
        onSessionExpiredInBackground()
      } else if (blockedPackages.contains(pkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/focus", now)
        return
      }
    }

    // 4) Point 8: Ultra-responsive Mini-Player show/hide on window switches or social app content resume
    if (isDoomscrollApp(pkg)) {
      val warnLeft = if (warningActive) max(0, ((warningDeadlineMs - now + 500L) / 1000L).toInt()) else 0
      miniPlayer.showOrUpdate(
        doomScoreFloat.roundToInt(),
        doomTarget,
        dailyScreenTimeFloat.roundToInt(),
        dailyScreenTimeTarget,
        warnLeft
      )
    } else if (evType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
      // Immediate hide on Home launcher or non-doomscroll app -> zero delay!
      miniPlayer.hide(immediate = isLauncherPkg(pkg))
    }
  }

  override fun onInterrupt() {}

  override fun onDestroy() {
    mainHandler.removeCallbacks(backgroundTicker)
    try { prefs.unregisterOnSharedPreferenceChangeListener(prefChangeListener) } catch (_: Exception) {}
    miniPlayer.destroy()
    persistDoomScore()
    instance = null
    super.onDestroy()
  }

  // ── 1-Second Background Ticker (survives recents kill, offline, screen off/on) ──

  private fun onOneSecondTick() {
    val now = System.currentTimeMillis()

    // 1. Auto-expire Penalty Timer at exact end timestamp
    if (penaltyEndMs > 0L && now >= penaltyEndMs) {
      onPenaltyExpired()
    }

    // 2. Auto-expire Goal Session at exact end timestamp (separate from Focus Session!)
    if (goalEndMs > 0L && now >= goalEndMs) {
      onGoalSessionExpiredInBackground()
    }

    // 2b. Auto-expire Focus Session at exact end timestamp (even if Hadaf was swiped from recents!)
    if (sessionEndMs > 0L && now >= sessionEndMs) {
      onSessionExpiredInBackground()
    }

    // 2.5 Keep ONE single, rock-solid, un-dismissable live timer notification synced to exact endMs
    //     Uses ceil((endMs - now) / 1000.0) to match React Native screen countdown to the exact second!
    if (penaltyEndMs > now) {
      val remSecs = kotlin.math.ceil((penaltyEndMs - now) / 1000.0).toInt().coerceAtLeast(1)
      updatePinnedTimerNotification(mode = "penalty", remSecs = remSecs, endMs = penaltyEndMs)
    } else if (goalEndMs > now) {
      val remSecs = kotlin.math.ceil((goalEndMs - now) / 1000.0).toInt().coerceAtLeast(1)
      updatePinnedTimerNotification(mode = "goal", remSecs = remSecs, endMs = goalEndMs)
    } else if (sessionEndMs > now) {
      val remSecs = kotlin.math.ceil((sessionEndMs - now) / 1000.0).toInt().coerceAtLeast(1)
      updatePinnedTimerNotification(mode = "focus", remSecs = remSecs, endMs = sessionEndMs)
    }

    // 3. Re-enforce block if user somehow lingered in a blocked app
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val screenOn = pm.isInteractive

    // Refresh foreground package from rootInActiveWindow + UsageStatsManager fallback
    // so even on aggressive OEMs (Samsung/Xiaomi/OnePlus), Mini-Player ALWAYS detects Instagram/Snapchat/YouTube/FB/X!
    if (screenOn) {
      val rootPkg = try { rootInActiveWindow?.packageName?.toString() } catch (_: Exception) { null }
      if (!rootPkg.isNullOrEmpty() && rootPkg != packageName && !isTransientSystemPkg(rootPkg)) {
        currentForegroundPkg = rootPkg
      } else if (now - lastFgPollMs >= 2000L) {
        lastFgPollMs = now
        val usagePkg = detectForegroundViaUsageStats(now)
        if (!usagePkg.isNullOrEmpty() && !isTransientSystemPkg(usagePkg)) {
          currentForegroundPkg = usagePkg
        }
      }
    }

    if (screenOn && currentForegroundPkg.isNotEmpty() && currentForegroundPkg != packageName) {
      if (penaltyEndMs > now && penaltyBlockedPackages.contains(currentForegroundPkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://penalty", now)
        return
      }
      if (goalEndMs > now && goalBlockedPackages.contains(currentForegroundPkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/goals", now)
        return
      }
      if (isInScheduledWindow(currentForegroundPkg, now)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/goals", now)
        return
      }
      if (sessionEndMs > now && blockedPackages.contains(currentForegroundPkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/focus", now)
        return
      }
    }

    // 4. Monotonic DoomScore + Live Daily Screen Time Engine (works immediately even when Hadaf is closed!)
    resetIfNewDay()

    // Refresh real daily screen time from Android UsageStats every 30s so background alerts are always exact
    if (screenOn && now - lastUsageRefreshMs >= 30_000L) {
      lastUsageRefreshMs = now
      val realTodayMins = queryTodayTotalScreenTimeMins(now)
      if (realTodayMins > 0 && realTodayMins.toFloat() > dailyScreenTimeFloat) {
        dailyScreenTimeFloat = realTodayMins.toFloat()
      }
    }

    // Increment daily screen time live whenever user is actively using any real app
    val inActiveApp = screenOn &&
      currentForegroundPkg.isNotEmpty() &&
      currentForegroundPkg != packageName &&
      !isLauncherPkg(currentForegroundPkg) &&
      !isTransientSystemPkg(currentForegroundPkg)
    if (inActiveApp) {
      dailyScreenTimeFloat += (1f / 60f)
    }

    // Immediate background Screen Time Exceeded warning (fires STRICTLY ONCE per day + 3x vibration, even if Hadaf is closed!)
    val today = todayStr()
    val screenMinsInt = dailyScreenTimeFloat.roundToInt()
    if (screenOn && dailyScreenTimeTarget > 0 && screenMinsInt > dailyScreenTimeTarget && screenTimeWarnedDay != today) {
      screenTimeWarnedDay = today
      prefs.edit().putString(AppBlockerModule.KEY_SCREENTIME_WARNED_DAY, today).apply()
      vibrateThreeTimes()
      postAlertNotification(
        notifId = 2003,
        title = "⚠️ Daily Screen Time Limit Exceeded",
        body = "You've exceeded your ${formatMinutesShort(dailyScreenTimeTarget)} daily screen time target (${formatMinutesShort(screenMinsInt)} used). Step away now!"
      )
    }

    val inSocialApp = screenOn && isDoomscrollApp(currentForegroundPkg) && penaltyEndMs <= now

    if (inSocialApp) {
      doomScoreFloat = min(100f, doomScoreFloat + (1f / 60f))
      val scoreInt = doomScoreFloat.roundToInt()

      if (scoreInt > doomTarget || screenMinsInt > dailyScreenTimeTarget) {
        if (!warningActive) {
          startOneMinuteQuitWarning(now)
        } else if (now >= warningDeadlineMs) {
          // User failed to quit social media within 1 minute -> Activate escalating Cool Down!
          triggerDoomScorePenalty(now)
          return
        }
      } else if (warningActive) {
        warningActive = false
        warningDeadlineMs = 0L
      }

      val warnSecsLeft = if (warningActive) max(0, ((warningDeadlineMs - now + 500L) / 1000L).toInt()) else 0
      miniPlayer.showOrUpdate(scoreInt, doomTarget, screenMinsInt, dailyScreenTimeTarget, warnSecsLeft)
    } else {
      // User is off social media (or screen is off) -> hide mini-player & cancel warning (NO decay!)
      miniPlayer.hide(immediate = !screenOn)
      if (warningActive) {
        warningActive = false
        warningDeadlineMs = 0L
      }
    }

    if (now - lastDoomPersistMs >= 3000L) {
      persistDoomScore()
      lastDoomPersistMs = now
    }
  }

  private fun startOneMinuteQuitWarning(now: Long) {
    warningActive = true
    warningDeadlineMs = now + 60_000L

    val strikes = prefs.getInt(AppBlockerModule.KEY_DOOM_STRIKES, 0)
    // Point 11: 1st = 30 mins, 2nd = 1 hour, 3rd+ = 3 hours
    val durationLabel = when {
      strikes == 0 -> "30 minutes"
      strikes == 1 -> "1 hour"
      else -> "3 hours"
    }

    // Point 9: Vibrate 3 times, SINGLE warning notification popup
    vibrateThreeTimes()

    postAlertNotification(
      notifId = 996,
      title = "⚠️ Cool Down Warning — 1 Min Left!",
      body = "DoomScore target exceeded! Close this app within 60 seconds or Social Media & Games (except WhatsApp) will be locked for $durationLabel."
    )
  }

  private fun triggerDoomScorePenalty(now: Long) {
    warningActive = false
    warningDeadlineMs = 0L
    miniPlayer.hide(immediate = true)

    val strikes = prefs.getInt(AppBlockerModule.KEY_DOOM_STRIKES, 0)
    // Point 11: 1st = 30 mins, 2nd = 1 hour (60m), 3rd+ = 3 hours (180m)
    val durationMins = when {
      strikes == 0 -> 30
      strikes == 1 -> 60
      else -> 180
    }
    val nextStrikes = strikes + 1
    val endMs = now + durationMins * 60_000L
    // Point 3: Social media & games EXCEPT WhatsApp
    val penaltyPkgs = getCoolDownBlockedPackages(this)

    val durText = when (durationMins) {
      30 -> "30 minutes"
      60 -> "1 hour"
      else -> "3 hours"
    }
    val reason = "DoomScore exceeded ($durText Cool Down · #$nextStrikes today)"

    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, true)
      .putBoolean(AppBlockerModule.KEY_PENALTY_IS_COOLDOWN, true)
      .putLong(AppBlockerModule.KEY_PENALTY_END, endMs)
      .putStringSet(AppBlockerModule.KEY_PENALTY_BLOCKED, HashSet(penaltyPkgs))
      .putInt(AppBlockerModule.KEY_PENALTY_DURATION_MINS, durationMins)
      .putString(AppBlockerModule.KEY_PENALTY_REASON, reason)
      .putString(AppBlockerModule.KEY_PENALTY_TITLE, "COOL DOWN")
      .putInt(AppBlockerModule.KEY_DOOM_STRIKES, nextStrikes)
      .commit()

    penaltyBlockedPackages = penaltyPkgs
    penaltyEndMs = endMs

    HadafNotificationListenerService.instance?.purgeBlockedNotifications()

    postAlertNotification(
      notifId = 997,
      title = "COOL DOWN ACTIVE ($durText)",
      body = "Social Media & Games (except WhatsApp) are locked for $durText. Serve your Cool Down timer in Hadaf."
    )
    redirectToHadaf("mobile://penalty", now)
  }

  private fun onPenaltyExpired() {
    val wasCoolDown = prefs.getBoolean(AppBlockerModule.KEY_PENALTY_IS_COOLDOWN, false)
    val strikes = prefs.getInt(AppBlockerModule.KEY_DOOM_STRIKES, 0)

    penaltyBlockedPackages = emptySet()
    penaltyEndMs = 0L

    // Point 1: Reset DoomScore upon completing Cool Down:
    // 1st Cool Down -> 30, 2nd Cool Down -> 50, 3rd+ Cool Down -> 70
    if (wasCoolDown) {
      doomScoreFloat = when {
        strikes <= 1 -> 30f
        strikes == 2 -> 50f
        else -> 70f
      }
      warningActive = false
      warningDeadlineMs = 0L
    }

    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false)
      .putBoolean(AppBlockerModule.KEY_PENALTY_IS_COOLDOWN, false)
      .remove(AppBlockerModule.KEY_PENALTY_BLOCKED)
      .putLong(AppBlockerModule.KEY_PENALTY_END, 0L)
      .putFloat(AppBlockerModule.KEY_DOOM_SCORE, doomScoreFloat)
      .putLong(AppBlockerModule.KEY_DOOM_LAST_TICK, System.currentTimeMillis())
      .commit()

    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mgr.cancel(997)
      mgr.cancel(999)
    } catch (_: Exception) {}

    val title = if (wasCoolDown) "Cool Down Complete" else "Penalty Complete"
    val body = if (wasCoolDown) {
      "Cool Down finished! Your DoomScore has been reset to ${doomScoreFloat.roundToInt()}."
    } else {
      "Your penalty timer has ended. Apps are unlocked — stay disciplined!"
    }
    postAlertNotification(notifId = 995, title = title, body = body)
  }

  private fun onSessionExpiredInBackground() {
    val wasActive = prefs.getBoolean(AppBlockerModule.KEY_ACTIVE, false)
    blockedPackages = emptySet()
    sessionEndMs = 0L

    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_ACTIVE, false)
      .remove(AppBlockerModule.KEY_BLOCKED)
      .putLong(AppBlockerModule.KEY_SESSION_END, 0L)
      .putBoolean(AppBlockerModule.KEY_PENDING_COMPLETED, wasActive)
      .commit()

    // Dismiss the sticky countdown notification immediately
    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mgr.cancel(999)
    } catch (_: Exception) {}

    if (wasActive) {
      val now = System.currentTimeMillis()
      val lastFocusMs = prefs.getLong(AppBlockerModule.KEY_LAST_FOCUS_COMPLETE_NOTIF_MS, 0L)
      if (now - lastFocusMs >= 15_000L) {
        prefs.edit().putLong(AppBlockerModule.KEY_LAST_FOCUS_COMPLETE_NOTIF_MS, now).apply()
        vibrateThreeTimes()
        // Strictly ONE completion notification + 3x vibration (even if Hadaf was removed from recents!)
        postAlertNotification(
          notifId = 1001,
          title = "Focus Session Complete ⏰",
          body = "Your focus session is over and apps are unlocked! Open Hadaf to log your win."
        )
        playAlarmChime()
      }
    }
  }

  // ── Smooth Cold-Start-Safe Redirect (never spams or freezes Expo Router!) ──

  private fun redirectToHadaf(deepLinkUri: String, now: Long) {
    // 1.5s cooldown prevents repeated re-launches while Hadaf is cold-starting from Recents kill
    if (now - lastRedirectMs < 1500L) return
    lastRedirectMs = now

    try {
      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      if (launchIntent != null) {
        startActivity(launchIntent)
        return
      }
    } catch (_: Exception) {}

    try {
      val uriIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLinkUri)).apply {
        setPackage(packageName)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      startActivity(uriIntent)
    } catch (_: Exception) {}
  }

  private fun updatePinnedTimerNotification(mode: String, remSecs: Int, endMs: Long) {
    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channelId = "hadaf_live_timer_channel_v3"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ch = NotificationChannel(channelId, "Hadaf Live Timer", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Persistent countdown timer for Focus, Goal, and Penalty sessions"
          setShowBadge(false)
          setSound(null, null)
          enableVibration(false)
          lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        mgr.createNotificationChannel(ch)
      }

      val hrs = remSecs / 3600
      val mins = (remSecs % 3600) / 60
      val secs = remSecs % 60
      val clockStr = if (hrs > 0) {
        String.format("%02d:%02d:%02d", hrs, mins, secs)
      } else {
        String.format("%02d:%02d", mins, secs)
      }
      val endClockStr = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(endMs))
      val activePenTitle = prefs.getString(AppBlockerModule.KEY_PENALTY_TITLE, "PENALTY") ?: "PENALTY"
      val titleStr = when (mode) {
        "penalty" -> "$activePenTitle · $clockStr"
        "goal" -> "Goal Session · $clockStr"
        else -> "Focus Session · $clockStr"
      }
      val bodyStr = when (mode) {
        "penalty" -> "Apps locked until $endClockStr"
        "goal" -> "$goalTitle · Ends at $endClockStr"
        else -> "Focus active · Ends at $endClockStr"
      }

      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      val pi = PendingIntent.getActivity(this, 999, launchIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

      val notif = NotificationCompat.Builder(this, channelId)
        .setSmallIcon(AppBlockerModule.getStatusBarSmallIcon(this))
        .setLargeIcon(AppBlockerModule.getHourglassBitmap())
        .setColor(if (mode == "penalty") 0xFF0A0A0A.toInt() else 0xFF5B5CEB.toInt())
        .setContentTitle(titleStr)
        .setContentText(bodyStr)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setOngoing(true)
        .setAutoCancel(false)
        .setShowWhen(false)
        .setOnlyAlertOnce(true)
        .setSound(null)
        .setDefaults(0)
        .setContentIntent(pi)
        .build()

      // Enforce non-clearable ongoing flags so sliding it away cannot dismiss it
      notif.flags = notif.flags or android.app.Notification.FLAG_NO_CLEAR or android.app.Notification.FLAG_ONGOING_EVENT
      mgr.notify(999, notif)
    } catch (_: Exception) {}
  }

  // ── Session & Penalty State Sync ──────────────────────────────────────────

  fun onSessionStarted(packages: Set<String>, endMs: Long) {
    blockedPackages = HashSet(packages)
    sessionEndMs = endMs
    HadafNotificationListenerService.instance?.purgeBlockedNotifications()
  }

  fun onSessionStopped() {
    blockedPackages = emptySet()
    sessionEndMs = 0L
    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_ACTIVE, false)
      .remove(AppBlockerModule.KEY_BLOCKED)
      .putLong(AppBlockerModule.KEY_SESSION_END, 0L)
      .commit()
    try {
      if (penaltyEndMs <= System.currentTimeMillis() && goalEndMs <= System.currentTimeMillis()) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.cancel(999)
      }
    } catch (_: Exception) {}
  }

  fun onGoalSessionStarted(packages: Set<String>, endMs: Long, title: String) {
    goalBlockedPackages = HashSet(packages)
    goalEndMs = endMs
    goalTitle = title.ifEmpty { "Goal Session" }
    HadafNotificationListenerService.instance?.purgeBlockedNotifications()
  }

  fun onGoalSessionStopped() {
    goalBlockedPackages = emptySet()
    goalEndMs = 0L
    goalTitle = "Goal Session"
    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_GOAL_ACTIVE, false)
      .remove(AppBlockerModule.KEY_GOAL_BLOCKED)
      .putLong(AppBlockerModule.KEY_GOAL_END, 0L)
      .remove(AppBlockerModule.KEY_GOAL_TITLE)
      .commit()
    try {
      if (penaltyEndMs <= System.currentTimeMillis() && sessionEndMs <= System.currentTimeMillis()) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.cancel(999)
      }
    } catch (_: Exception) {}
  }

  private fun onGoalSessionExpiredInBackground() {
    val wasActive = goalEndMs > 0L
    val finishedTitle = goalTitle
    goalBlockedPackages = emptySet()
    goalEndMs = 0L
    goalTitle = "Goal Session"
    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_GOAL_ACTIVE, false)
      .remove(AppBlockerModule.KEY_GOAL_BLOCKED)
      .putLong(AppBlockerModule.KEY_GOAL_END, 0L)
      .remove(AppBlockerModule.KEY_GOAL_TITLE)
      .commit()
    try {
      if (penaltyEndMs <= System.currentTimeMillis() && sessionEndMs <= System.currentTimeMillis()) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.cancel(999)
      }
    } catch (_: Exception) {}

    if (wasActive) {
      val now = System.currentTimeMillis()
      val lastGoalMs = prefs.getLong(AppBlockerModule.KEY_LAST_GOAL_COMPLETE_NOTIF_MS, 0L)
      if (now - lastGoalMs >= 15_000L) {
        prefs.edit().putLong(AppBlockerModule.KEY_LAST_GOAL_COMPLETE_NOTIF_MS, now).apply()
        vibrateThreeTimes()
        postAlertNotification(
          notifId = 1002,
          title = "Goal Session Complete 🎯",
          body = "Your Goal Session \"$finishedTitle\" is complete and apps are unlocked!"
        )
        playAlarmChime()
      }
    }
  }

  fun hasActiveTimerNow(): Boolean {
    val now = System.currentTimeMillis()
    return (penaltyEndMs > now) || (goalEndMs > now) || (sessionEndMs > now)
  }

  fun hasActiveScheduledGoalWindowNow(now: Long): Boolean {
    return hasAnyActiveScheduledWindow(now)
  }

  fun resetDoomScoreOnly() {
    doomScoreFloat = 0f
    warningActive = false
    warningDeadlineMs = 0L
  }

  fun onPenaltyStarted(packages: Set<String>, endMs: Long) {
    penaltyBlockedPackages = HashSet(packages)
    penaltyEndMs = endMs
    warningActive = false
    warningDeadlineMs = 0L
    miniPlayer.hide()
    HadafNotificationListenerService.instance?.purgeBlockedNotifications()
  }

  fun updateDoomTarget(target: Int) {
    doomTarget = target.coerceIn(10, 90)
  }

  fun syncDoomScoreFloor(floorScore: Float) {
    if (floorScore > doomScoreFloat) {
      doomScoreFloat = floorScore.coerceIn(0f, 100f)
    }
  }

  fun updateDailyScreenTimeTarget(targetMins: Int) {
    dailyScreenTimeTarget = targetMins.coerceIn(30, 300)
  }

  fun syncDailyScreenTime(minutes: Float) {
    val safe = minutes.coerceAtLeast(0f)
    // Authoritative sync from Digital Wellbeing UsageStats so mini-player matches Dashboard 1:1
    dailyScreenTimeFloat = safe
  }

  private fun todayStr(): String {
    return java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
  }

  fun resetForNewDayNow() {
    doomScoreFloat = 0f
    dailyScreenTimeFloat = 0f
    screenTimeWarnedDay = ""
    warningActive = false
    warningDeadlineMs = 0L
  }

  private fun resetIfNewDay() {
    val today = todayStr()
    val savedDay = prefs.getString(AppBlockerModule.KEY_DOOM_DAY, null)
    if (savedDay != today) {
      resetForNewDayNow()
      prefs.edit()
        .putString(AppBlockerModule.KEY_DOOM_DAY, today)
        .putInt(AppBlockerModule.KEY_DOOM_STRIKES, 0)
        .putInt(AppBlockerModule.KEY_FORFEIT_STRIKES, 0)
        .putFloat(AppBlockerModule.KEY_DOOM_SCORE, 0f)
        .putFloat(AppBlockerModule.KEY_DAILY_SCREENTIME_MINS, 0f)
        .apply()
    }
  }

  private fun isLauncherPkg(pkg: String): Boolean {
    val lower = pkg.lowercase()
    return lower.contains("launcher") || lower.contains("miui.home") || lower.contains("trebuchet")
  }

  private fun isUninstallOrAppInfoAttempt(pkg: String, event: AccessibilityEvent): Boolean {
    val lowerPkg = pkg.lowercase()
    val isInstaller = lowerPkg.contains("packageinstaller")
    val isSettings = lowerPkg == "com.android.settings"
    if (!isInstaller && !isSettings) return false

    // Check event text + active window nodes for "Hadaf" + uninstall/force stop/app info
    val combinedText = StringBuilder()
    event.text?.forEach { combinedText.append(" ").append(it) }
    try {
      val root = rootInActiveWindow
      if (root != null) {
        val hadafNodes = root.findAccessibilityNodeInfosByText("Hadaf")
        if (!hadafNodes.isNullOrEmpty()) {
          combinedText.append(" hadaf")
        }
        val uninstallNodes = root.findAccessibilityNodeInfosByText("Uninstall")
        if (!uninstallNodes.isNullOrEmpty()) {
          combinedText.append(" uninstall")
        }
        val forceStopNodes = root.findAccessibilityNodeInfosByText("Force stop")
        if (!forceStopNodes.isNullOrEmpty()) {
          combinedText.append(" force stop")
        }
      }
    } catch (_: Exception) {}

    val lowerText = combinedText.toString().lowercase()
    if (isInstaller && lowerText.contains("hadaf")) return true
    if (isSettings && lowerText.contains("hadaf") && (lowerText.contains("uninstall") || lowerText.contains("force stop"))) {
      return true
    }
    return false
  }

  private fun hasAnyActiveScheduledWindow(now: Long): Boolean {
    try {
      val raw = prefs.getString(AppBlockerModule.KEY_SCHEDULED, null)
      if (raw.isNullOrEmpty()) return false
      val windows = JSONArray(raw)
      for (i in 0 until windows.length()) {
        val window = windows.optJSONObject(i) ?: continue
        val start = window.optLong("start", 0L)
        val end = window.optLong("end", 0L)
        if (now in start until end) return true
      }
    } catch (_: Exception) {}
    return false
  }

  fun syncStateFromPrefs() {
    val now = System.currentTimeMillis()
    doomTarget = prefs.getInt(AppBlockerModule.KEY_DOOM_TARGET, 60).coerceIn(10, 90)
    dailyScreenTimeTarget = prefs.getInt(AppBlockerModule.KEY_DAILY_SCREENTIME_TARGET, 180).coerceIn(30, 300)

    val prefActive = prefs.getBoolean(AppBlockerModule.KEY_ACTIVE, false)
    val prefEnd = prefs.getLong(AppBlockerModule.KEY_SESSION_END, 0L)
    if (prefActive && prefEnd > 0L) {
      sessionEndMs = prefEnd
      val storedSet = prefs.getStringSet(AppBlockerModule.KEY_BLOCKED, emptySet())
      if (!storedSet.isNullOrEmpty()) {
        blockedPackages = HashSet(storedSet)
      }
    } else {
      sessionEndMs = 0L
      blockedPackages = emptySet()
    }

    val gActive = prefs.getBoolean(AppBlockerModule.KEY_GOAL_ACTIVE, false)
    val gEnd = prefs.getLong(AppBlockerModule.KEY_GOAL_END, 0L)
    if (gActive && gEnd > 0L) {
      goalEndMs = gEnd
      goalTitle = prefs.getString(AppBlockerModule.KEY_GOAL_TITLE, "Goal Session") ?: "Goal Session"
      val storedGoalSet = prefs.getStringSet(AppBlockerModule.KEY_GOAL_BLOCKED, emptySet())
      if (!storedGoalSet.isNullOrEmpty()) {
        goalBlockedPackages = HashSet(storedGoalSet)
      }
    } else {
      goalEndMs = 0L
      goalBlockedPackages = emptySet()
    }

    screenTimeWarnedDay = prefs.getString(AppBlockerModule.KEY_SCREENTIME_WARNED_DAY, "") ?: ""

    val penActive = prefs.getBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false)
    val penEnd = prefs.getLong(AppBlockerModule.KEY_PENALTY_END, 0L)
    if (penActive && penEnd > 0L) {
      penaltyEndMs = penEnd
      val storedPen = prefs.getStringSet(AppBlockerModule.KEY_PENALTY_BLOCKED, emptySet())
      if (!storedPen.isNullOrEmpty()) {
        penaltyBlockedPackages = HashSet(storedPen)
      }
    } else {
      penaltyEndMs = 0L
      penaltyBlockedPackages = emptySet()
    }
  }

  private fun restoreDoomScoreWithOfflineDecay() {
    resetIfNewDay()
    // Point 1: Monotonic DoomScore — never decreases on its own!
    val saved = prefs.getFloat(AppBlockerModule.KEY_DOOM_SCORE, 0f)
    doomScoreFloat = saved.coerceIn(0f, 100f)
    dailyScreenTimeFloat = prefs.getFloat(AppBlockerModule.KEY_DAILY_SCREENTIME_MINS, 0f).coerceAtLeast(0f)
    dailyScreenTimeTarget = prefs.getInt(AppBlockerModule.KEY_DAILY_SCREENTIME_TARGET, 180).coerceIn(30, 300)
    lastDoomPersistMs = System.currentTimeMillis()
  }

  private fun persistDoomScore() {
    prefs.edit()
      .putFloat(AppBlockerModule.KEY_DOOM_SCORE, doomScoreFloat)
      .putFloat(AppBlockerModule.KEY_DAILY_SCREENTIME_MINS, dailyScreenTimeFloat)
      .putLong(AppBlockerModule.KEY_DOOM_LAST_TICK, System.currentTimeMillis())
      .apply()
  }

  private fun isDoomscrollApp(pkg: String): Boolean {
    if (pkg.isEmpty()) return false
    if (DOOMSCROLL_SOCIAL_PACKAGES.contains(pkg)) return true
    val lower = pkg.lowercase()
    return lower.contains("instagram") ||
      lower.contains("snapchat") ||
      lower.contains("youtube") ||
      lower.contains("tiktok") ||
      lower.contains("musically") ||
      lower.contains("reddit") ||
      lower.contains("twitter") ||
      lower == "com.x.android" ||
      lower.contains("facebook")
  }

  private fun hasUsageAccess(): Boolean {
    return try {
      val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), packageName)
      } else {
        @Suppress("DEPRECATION")
        appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), packageName)
      }
      mode == AppOpsManager.MODE_ALLOWED
    } catch (_: Exception) {
      false
    }
  }

  /**
   * Reliable fallback foreground app detector using UsageEvents over the last 5 minutes.
   * Tracks RESUMED vs PAUSED/SCREEN_OFF so even if a user scrolls Reels for 4 minutes without
   * opening a new activity, Hadaf STILL knows Instagram/Snapchat/YouTube/Facebook/X is active!
   */
  private fun detectForegroundViaUsageStats(now: Long): String? {
    if (!hasUsageAccess()) return null
    return try {
      val um = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
      val events = um.queryEvents(now - 300_000L, now)
      val ev = UsageEvents.Event()
      var activePkg: String? = null
      while (events != null && events.hasNextEvent()) {
        events.getNextEvent(ev)
        val t = ev.eventType
        val p = ev.packageName
        if (t == UsageEvents.Event.SCREEN_NON_INTERACTIVE || t == UsageEvents.Event.DEVICE_SHUTDOWN) {
          activePkg = null
        } else if (t == UsageEvents.Event.ACTIVITY_RESUMED && !p.isNullOrEmpty() && !isTransientSystemPkg(p)) {
          activePkg = p
        } else if (t == UsageEvents.Event.ACTIVITY_PAUSED && !p.isNullOrEmpty() && p == activePkg) {
          // Only clear if another app doesn't immediately resume
          activePkg = null
        }
      }
      activePkg
    } catch (_: Exception) {
      null
    }
  }

  /**
   * Computes today's total screen time directly from Android UsageEvents (Digital Wellbeing standard)
   * so background Screen Time Exceeded warnings fire IMMEDIATELY even if Hadaf is never opened!
   */
  private fun queryTodayTotalScreenTimeMins(now: Long): Int {
    if (!hasUsageAccess()) return 0
    return try {
      val um = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
      val cal = java.util.Calendar.getInstance().apply {
        set(java.util.Calendar.HOUR_OF_DAY, 0)
        set(java.util.Calendar.MINUTE, 0)
        set(java.util.Calendar.SECOND, 0)
        set(java.util.Calendar.MILLISECOND, 0)
      }
      val events = um.queryEvents(cal.timeInMillis, now)
      val ev = UsageEvents.Event()
      val resumedAt = mutableMapOf<String, Long>()
      var totalMs = 0L

      fun closeAll(ts: Long) {
        for ((_, start) in resumedAt) {
          if (ts > start) totalMs += (ts - start).coerceAtMost(6 * 3600_000L)
        }
        resumedAt.clear()
      }

      while (events != null && events.hasNextEvent()) {
        events.getNextEvent(ev)
        val t = ev.eventType
        val ts = ev.timeStamp
        if (t == UsageEvents.Event.SCREEN_NON_INTERACTIVE || t == UsageEvents.Event.DEVICE_SHUTDOWN) {
          closeAll(ts)
          continue
        }
        val pkg = ev.packageName ?: continue
        if (pkg == packageName || isLauncherPkg(pkg) || isTransientSystemPkg(pkg)) {
          if (t == UsageEvents.Event.ACTIVITY_RESUMED) closeAll(ts)
          continue
        }
        if (t == UsageEvents.Event.ACTIVITY_RESUMED) {
          closeAll(ts)
          resumedAt[pkg] = ts
        } else if (t == UsageEvents.Event.ACTIVITY_PAUSED) {
          val start = resumedAt.remove(pkg)
          if (start != null && ts > start) {
            totalMs += (ts - start).coerceAtMost(6 * 3600_000L)
          }
        }
      }
      closeAll(now)
      (totalMs / 60_000L).toInt().coerceAtLeast(0)
    } catch (_: Exception) {
      0
    }
  }

  private fun formatMinutesShort(mins: Int): String {
    val m = max(0, mins)
    val h = m / 60
    val r = m % 60
    return when {
      h > 0 && r > 0 -> "${h}h ${r}m"
      h > 0 -> "${h}h"
      else -> "${r}m"
    }
  }

  private fun isTransientSystemPkg(pkg: String): Boolean {
    val lower = pkg.lowercase()
    return lower == "android" ||
      lower == "com.android.systemui" ||
      lower.contains("inputmethod") ||
      lower.contains("honeyboard") ||
      lower.contains("gboard") ||
      lower.contains("swiftkey") ||
      lower.contains("permissioncontroller") ||
      lower.contains("google.android.gms") ||
      lower.contains("miui.securitycenter") ||
      lower.contains("samsung.android.incallui")
  }

  private fun vibrateThreeTimes() {
    vibrateTriple(this)
  }

  private fun playAlarmChime() {
    try {
      val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      val ringtone = RingtoneManager.getRingtone(this, alarmUri)
      if (ringtone != null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
          ringtone.audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        }
        ringtone.play()
        mainHandler.postDelayed({
          try { if (ringtone.isPlaying) ringtone.stop() } catch (_: Exception) {}
        }, 6000L)
      }
    } catch (_: Exception) {}
  }

  private fun postAlertNotification(notifId: Int, title: String, body: String) {
    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channelId = "hadaf_penalty_alerts_v1"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ch = NotificationChannel(channelId, "Hadaf Alerts & Penalties", NotificationManager.IMPORTANCE_HIGH).apply {
          enableVibration(true)
          vibrationPattern = longArrayOf(0, 350, 200, 350, 200, 350)
          lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        mgr.createNotificationChannel(ch)
      }
      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pi = PendingIntent.getActivity(this, notifId, launchIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val notif = NotificationCompat.Builder(this, channelId)
        .setSmallIcon(AppBlockerModule.getStatusBarSmallIcon(this))
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setContentIntent(pi)
        .build()
      mgr.notify(notifId, notif)
    } catch (_: Exception) {}
  }

  private fun isInScheduledWindow(pkg: String, now: Long): Boolean {
    try {
      val raw = prefs.getString(AppBlockerModule.KEY_SCHEDULED, null)
      if (raw.isNullOrEmpty()) return false
      val windows = JSONArray(raw)
      for (i in 0 until windows.length()) {
        val window = windows.optJSONObject(i) ?: continue
        val start = window.optLong("start", 0L)
        val end = window.optLong("end", 0L)
        if (now < start || now >= end) continue
        val pkgs = window.optJSONArray("pkgs") ?: continue
        for (j in 0 until pkgs.length()) {
          if (pkgs.optString(j) == pkg) return true
        }
      }
    } catch (_: Exception) {}
    return false
  }
}
