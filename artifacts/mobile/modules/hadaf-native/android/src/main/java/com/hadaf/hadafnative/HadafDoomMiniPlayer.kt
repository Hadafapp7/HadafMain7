package com.hadaf.hadafnative

import android.accessibilityservice.AccessibilityService
import android.animation.ArgbEvaluator
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.util.TypedValue
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import kotlin.math.abs
import kotlin.math.max

/**
 * HadafDoomMiniPlayer
 *
 * Zero-glitch, opaque Black & White floating Dual-Telemetry pill (same compact 138dp x 48dp size):
 *  - Shows BOTH live DoomScore AND Daily Screen Time simultaneously with concentric dual-arc rings
 *    around the Hadaf emblem + side-by-side micro-telemetry columns & hairline progress bars
 *  - Independent Green -> Amber -> Red color logic for both DoomScore and Daily Screen Time
 *  - Outer border smoothly tracks the higher risk ratio of the two metrics
 *  - Attached ONCE to WindowManager and toggled via View.VISIBLE / View.GONE (zero flicker)
 *  - Marked IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS so it NEVER triggers self-events
 *  - Tap to open Hadaf; drag + snap-to-edge physics; no cancel/close button
 */
class HadafDoomMiniPlayer(
  private val context: Context,
  private val onPillClick: () -> Unit = {}
) {

  private var activeWindowManager: WindowManager? = null
  private val mainHandler = Handler(Looper.getMainLooper())
  private var pillView: DoomPillCanvasView? = null
  private var layoutParams: WindowManager.LayoutParams? = null
  private var isAttached = false
  private var isShowing = false

  private var currentScore: Int = 0
  private var currentTarget: Int = 60
  private var currentScreenMins: Int = 0
  private var currentScreenTarget: Int = 180
  private var warningSecondsLeft: Int = 0

  private var currentAccentColor: Int = Color.parseColor("#22C55E")
  private var targetAccentColor: Int = Color.parseColor("#22C55E")
  private var currentDoomColor: Int = Color.parseColor("#22C55E")
  private var currentScreenColor: Int = Color.parseColor("#22C55E")

  private var colorAnimator: ValueAnimator? = null
  private var snapAnimator: ValueAnimator? = null
  private var pendingHideRunnable: Runnable? = null

  private val evaluator = ArgbEvaluator()
  private val dp = context.resources.displayMetrics.density
  private fun currentScreenW(): Int = context.resources.displayMetrics.widthPixels
  private fun currentScreenH(): Int = context.resources.displayMetrics.heightPixels

  fun showOrUpdate(
    score: Int,
    target: Int,
    screenTimeMins: Int,
    screenTimeTargetMins: Int,
    warningSecsLeft: Int
  ) {
    mainHandler.post {
      pendingHideRunnable?.let { mainHandler.removeCallbacks(it) }
      pendingHideRunnable = null

      val canOverlay = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
      val isA11yService = context is AccessibilityService
      if (!canOverlay && !isA11yService) {
        return@post
      }

      val nextScore = score.coerceIn(0, 100)
      val nextTarget = target.coerceIn(10, 90)
      val nextScreen = max(0, screenTimeMins)
      val nextScreenTarget = screenTimeTargetMins.coerceIn(30, 300)
      val nextWarn = max(0, warningSecsLeft)

      val changed = nextScore != currentScore ||
        nextTarget != currentTarget ||
        nextScreen != currentScreenMins ||
        nextScreenTarget != currentScreenTarget ||
        nextWarn != warningSecondsLeft
      val droppedSharply = nextScore < currentScore - 5

      currentScore = nextScore
      currentTarget = nextTarget
      currentScreenMins = nextScreen
      currentScreenTarget = nextScreenTarget
      warningSecondsLeft = nextWarn

      val doomRatio = (currentScore.toFloat() / max(1, currentTarget).toFloat()).coerceIn(0f, 1.25f)
      val screenRatio = (currentScreenMins.toFloat() / max(1, currentScreenTarget).toFloat()).coerceIn(0f, 1.25f)

      currentDoomColor = computeRatioColor(doomRatio, warningSecondsLeft > 0)
      currentScreenColor = computeRatioColor(screenRatio, warningSecondsLeft > 0)
      val desiredAccent = computeRatioColor(max(doomRatio, screenRatio), warningSecondsLeft > 0)

      if (droppedSharply || !isShowing) {
        colorAnimator?.cancel()
        targetAccentColor = desiredAccent
        currentAccentColor = desiredAccent
      } else if (desiredAccent != targetAccentColor) {
        targetAccentColor = desiredAccent
        animateAccentColor(desiredAccent)
      }

      // Auto-heal if Android detached the window (e.g. after screen rotation, SystemUI restart, or pre-bind attach)
      if (!isAttached || pillView == null || pillView?.isAttachedToWindow == false) {
        if (pillView != null && isAttached) {
          try {
            activeWindowManager?.removeViewImmediate(pillView)
          } catch (_: Exception) {}
        }
        isAttached = false
        isShowing = false
        pillView = null
        attachView()
      }

      val v = pillView ?: return@post
      val needsRedraw = !isShowing || v.visibility != View.VISIBLE || changed || droppedSharply
      if (!isShowing || v.visibility != View.VISIBLE) {
        isShowing = true
        v.visibility = View.VISIBLE
      }
      if (needsRedraw) {
        v.updateState(
          currentScore,
          currentTarget,
          currentScreenMins,
          currentScreenTarget,
          warningSecondsLeft,
          currentAccentColor,
          currentDoomColor,
          currentScreenColor
        )
      }
    }
  }

  /**
   * Hides the pill crisply. Uses a fast 80ms debounce for app switches (or instant when immediate=true)
   * so switching tabs or going to Home screen responds immediately without glitches.
   */
  fun hide(immediate: Boolean = false) {
    mainHandler.post {
      pendingHideRunnable?.let { mainHandler.removeCallbacks(it) }
      pendingHideRunnable = null

      if (!isAttached || !isShowing) return@post

      if (immediate) {
        isShowing = false
        pillView?.visibility = View.GONE
        return@post
      }

      val r = Runnable {
        pendingHideRunnable = null
        isShowing = false
        pillView?.visibility = View.GONE
      }
      pendingHideRunnable = r
      mainHandler.postDelayed(r, 80L)
    }
  }

  /** Called only when AccessibilityService is destroyed. */
  fun destroy() {
    mainHandler.post {
      pendingHideRunnable?.let { mainHandler.removeCallbacks(it) }
      pendingHideRunnable = null
      colorAnimator?.cancel()
      snapAnimator?.cancel()
      if (isAttached) {
        try {
          pillView?.let { activeWindowManager?.removeViewImmediate(it) }
        } catch (_: Exception) {}
      }
      pillView = null
      layoutParams = null
      activeWindowManager = null
      isAttached = false
      isShowing = false
    }
  }

  private fun computeRatioColor(ratio: Float, isWarning: Boolean): Int {
    if (isWarning) return Color.parseColor("#EF4444")
    val green = Color.parseColor("#22C55E")
    val amber = Color.parseColor("#F59E0B")
    val red = Color.parseColor("#EF4444")

    return when {
      ratio <= 0.55f -> {
        val f = (ratio / 0.55f).coerceIn(0f, 1f)
        evaluator.evaluate(f, green, amber) as Int
      }
      else -> {
        val f = ((ratio - 0.55f) / 0.45f).coerceIn(0f, 1f)
        evaluator.evaluate(f, amber, red) as Int
      }
    }
  }

  private fun animateAccentColor(newColor: Int) {
    if (newColor == currentAccentColor) return
    colorAnimator?.cancel()
    val startColor = currentAccentColor
    colorAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 420L
      interpolator = DecelerateInterpolator()
      addUpdateListener { anim ->
        val frac = anim.animatedValue as Float
        currentAccentColor = evaluator.evaluate(frac, startColor, newColor) as Int
        if (isShowing) {
          pillView?.updateState(
            currentScore,
            currentTarget,
            currentScreenMins,
            currentScreenTarget,
            warningSecondsLeft,
            currentAccentColor,
            currentDoomColor,
            currentScreenColor
          )
        }
      }
      start()
    }
  }

  private fun tryAddOverlayWindow(
    view: View,
    wm: WindowManager,
    overlayType: Int,
    pillW: Int,
    pillH: Int
  ): WindowManager.LayoutParams? {
    val params = WindowManager.LayoutParams(
      pillW,
      pillH,
      overlayType,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
        WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = currentScreenW() - pillW - (12 * dp).toInt()
      y = (currentScreenH() * 0.22f).toInt()
    }
    return try {
      wm.addView(view, params)
      params
    } catch (e: Exception) {
      Log.w("HadafMiniPlayer", "addView failed for type=$overlayType: ${e.message}")
      null
    }
  }

  private fun attachView() {
    val view = DoomPillCanvasView(context).apply {
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      visibility = View.VISIBLE
    }
    // Exact same compact footprint (138dp x 48dp)
    val pillW = (138 * dp).toInt()
    val pillH = (48 * dp).toInt()

    var chosenWm: WindowManager? = null
    var chosenParams: WindowManager.LayoutParams? = null

    val canDrawOverlays = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    // Strategy 1: Standard TYPE_APPLICATION_OVERLAY when Display Over Other Apps permission is granted
    // (Most reliable across Samsung OneUI, Xiaomi MIUI/HyperOS, OnePlus OxygenOS, Pixel Android 12-16)
    if (canDrawOverlays) {
      val appType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      } else {
        @Suppress("DEPRECATION")
        WindowManager.LayoutParams.TYPE_PHONE
      }
      val wm = context.applicationContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
      val params = tryAddOverlayWindow(view, wm, appType, pillW, pillH)
      if (params != null) {
        chosenWm = wm
        chosenParams = params
      }
    }

    // Strategy 2: TYPE_ACCESSIBILITY_OVERLAY fallback (works without SYSTEM_ALERT_WINDOW!)
    if (chosenParams == null && context is AccessibilityService && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1) {
      val a11yWm: WindowManager = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          val dm = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
          val display = dm.getDisplay(Display.DEFAULT_DISPLAY)
          if (display != null) {
            val winCtx = context.createDisplayContext(display)
              .createWindowContext(WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, null)
            winCtx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
          } else {
            context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
          }
        } else {
          context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        }
      } catch (_: Exception) {
        context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
      }

      val params = tryAddOverlayWindow(
        view,
        a11yWm,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        pillW,
        pillH
      )
      if (params != null) {
        chosenWm = a11yWm
        chosenParams = params
      }
    }

    if (chosenWm != null && chosenParams != null) {
      setupDragBehavior(view, chosenWm, chosenParams, pillW, pillH)
      activeWindowManager = chosenWm
      pillView = view
      layoutParams = chosenParams
      isAttached = true
      isShowing = true
      // Immediately render current telemetry on first frame so it NEVER attaches blank or stale!
      view.updateState(
        currentScore,
        currentTarget,
        currentScreenMins,
        currentScreenTarget,
        warningSecondsLeft,
        currentAccentColor,
        currentDoomColor,
        currentScreenColor
      )
    } else {
      isAttached = false
      isShowing = false
    }
  }

  private fun setupDragBehavior(
    view: View,
    wm: WindowManager,
    params: WindowManager.LayoutParams,
    pillW: Int,
    pillH: Int
  ) {
    var initX = 0
    var initY = 0
    var touchStartX = 0f
    var touchStartY = 0f
    var downTimeMs = 0L
    var movedBeyondSlop = false
    val touchSlopPx = 10f * dp

    view.setOnTouchListener { _, event ->
      val sw = currentScreenW()
      val sh = currentScreenH()
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          snapAnimator?.cancel()
          initX = params.x
          initY = params.y
          touchStartX = event.rawX
          touchStartY = event.rawY
          downTimeMs = System.currentTimeMillis()
          movedBeyondSlop = false
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - touchStartX
          val dy = event.rawY - touchStartY
          if (!movedBeyondSlop && (abs(dx) > touchSlopPx || abs(dy) > touchSlopPx)) {
            movedBeyondSlop = true
          }
          if (movedBeyondSlop) {
            params.x = (initX + dx.toInt()).coerceIn(0, max(0, sw - pillW))
            params.y = (initY + dy.toInt()).coerceIn((36 * dp).toInt(), max((36 * dp).toInt(), sh - pillH - (64 * dp).toInt()))
            if (isAttached) {
              try {
                wm.updateViewLayout(view, params)
              } catch (_: Exception) {}
            }
          }
          true
        }
        MotionEvent.ACTION_UP -> {
          val elapsed = System.currentTimeMillis() - downTimeMs
          if (!movedBeyondSlop && elapsed < 400L) {
            hide(immediate = true)
            onPillClick()
            return@setOnTouchListener true
          }
          val margin = (10 * dp).toInt()
          val mid = sw / 2
          val targetX = if (params.x + pillW / 2 < mid) margin else max(margin, sw - pillW - margin)
          val startX = params.x
          if (abs(targetX - startX) > 2) {
            snapAnimator?.cancel()
            snapAnimator = ValueAnimator.ofInt(startX, targetX).apply {
              duration = 260L
              interpolator = DecelerateInterpolator()
              addUpdateListener { anim ->
                params.x = anim.animatedValue as Int
                if (isAttached) {
                  try {
                    wm.updateViewLayout(view, params)
                  } catch (_: Exception) {}
                }
              }
              start()
            }
          }
          true
        }
        MotionEvent.ACTION_CANCEL -> true
        else -> false
      }
    }
  }

  private class DoomPillCanvasView(ctx: Context) : View(ctx) {
    private val dp = ctx.resources.displayMetrics.density

    private var score: Int = 0
    private var target: Int = 60
    private var screenMins: Int = 0
    private var screenTarget: Int = 180
    private var warningSecs: Int = 0
    private var accentColor: Int = Color.parseColor("#22C55E")
    private var doomColor: Int = Color.parseColor("#22C55E")
    private var screenColor: Int = Color.parseColor("#22C55E")

    private val logoBitmap: Bitmap? = loadHadafLogo(ctx)

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#0A0A0A")
      style = Paint.Style.FILL
    }
    private val innerHighlightPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#18181B")
      style = Paint.Style.FILL
    }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2.0f * dp
    }
    private val outerTrackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#27272A")
      style = Paint.Style.STROKE
      strokeWidth = 2.2f * dp
      strokeCap = Paint.Cap.ROUND
    }
    private val outerProgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2.4f * dp
      strokeCap = Paint.Cap.ROUND
    }
    private val innerTrackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#202024")
      style = Paint.Style.STROKE
      strokeWidth = 1.9f * dp
      strokeCap = Paint.Cap.ROUND
    }
    private val innerProgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2.0f * dp
      strokeCap = Paint.Cap.ROUND
    }
    private val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#27272A")
      strokeWidth = 1f * dp
    }
    private val valPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 12.2f, ctx.resources.displayMetrics)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    private val warnValPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#FCA5A5")
      textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 14f, ctx.resources.displayMetrics)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    private val microPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 7.2f, ctx.resources.displayMetrics)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      letterSpacing = 0.06f
    }
    private val barTrackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#27272A")
      style = Paint.Style.FILL
    }
    private val barFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
    }
    private val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    private val pillRect = RectF()
    private val outerRingRect = RectF()
    private val innerRingRect = RectF()
    private val logoRect = RectF()
    private val barRect = RectF()

    init {
      elevation = 10f * dp
    }

    fun updateState(
      s: Int,
      t: Int,
      sMins: Int,
      sTarget: Int,
      warn: Int,
      accent: Int,
      dColor: Int,
      scColor: Int
    ) {
      score = s
      target = t
      screenMins = sMins
      screenTarget = sTarget
      warningSecs = warn
      accentColor = accent
      doomColor = dColor
      screenColor = scColor
      invalidate()
    }

    private fun formatCompactMins(mins: Int): String {
      val m = max(0, mins)
      val h = m / 60
      val r = m % 60
      return when {
        h > 0 && r > 0 -> "${h}h${r}m"
        h > 0 -> "${h}h"
        else -> "${r}m"
      }
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val w = width.toFloat()
      val h = height.toFloat()
      val pad = 1.8f * dp
      val radius = (h - pad * 2) / 2f

      // 1. Opaque Obsidian Capsule + Smooth Dynamic Accent Border
      pillRect.set(pad, pad, w - pad, h - pad)
      canvas.drawRoundRect(pillRect, radius, radius, bgPaint)
      borderPaint.color = accentColor
      canvas.drawRoundRect(pillRect, radius, radius, borderPaint)

      // 2. Left Dual-Concentric Telemetry Rings around Hadaf Emblem
      val cx = pad + radius
      val cy = h / 2f
      val outerR = 16.0f * dp
      val innerR = 12.2f * dp

      canvas.drawCircle(cx, cy, innerR - 1.5f * dp, innerHighlightPaint)

      // Outer ring = DoomScore progress
      outerRingRect.set(cx - outerR, cy - outerR, cx + outerR, cy + outerR)
      canvas.drawArc(outerRingRect, 0f, 360f, false, outerTrackPaint)
      val doomPct = if (warningSecs > 0) {
        (warningSecs.toFloat() / 60f).coerceIn(0f, 1f)
      } else {
        (score.toFloat() / max(1, target).toFloat()).coerceIn(0.05f, 1f)
      }
      outerProgPaint.color = doomColor
      canvas.drawArc(outerRingRect, -90f, 360f * doomPct, false, outerProgPaint)

      // Inner ring = Daily Screen Time progress
      innerRingRect.set(cx - innerR, cy - innerR, cx + innerR, cy + innerR)
      canvas.drawArc(innerRingRect, 0f, 360f, false, innerTrackPaint)
      val screenPct = if (warningSecs > 0) {
        (warningSecs.toFloat() / 60f).coerceIn(0f, 1f)
      } else {
        (screenMins.toFloat() / max(1, screenTarget).toFloat()).coerceIn(0.05f, 1f)
      }
      innerProgPaint.color = screenColor
      canvas.drawArc(innerRingRect, -90f, 360f * screenPct, false, innerProgPaint)

      // Center Hadaf Logo
      val logoHalf = 7.4f * dp
      if (logoBitmap != null) {
        logoRect.set(cx - logoHalf, cy - logoHalf, cx + logoHalf, cy + logoHalf)
        canvas.drawBitmap(logoBitmap, null, logoRect, logoPaint)
      } else {
        val emblemPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          color = Color.WHITE
          textSize = 9.5f * dp
          typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
          textAlign = Paint.Align.CENTER
        }
        canvas.drawText("H", cx, cy + 3.4f * dp, emblemPaint)
      }

      val contentStart = cx + outerR + 6f * dp
      if (warningSecs > 0) {
        // High-urgency 1-min countdown mode
        val secStr = String.format("0:%02d", warningSecs)
        canvas.drawText(secStr, contentStart + 4f * dp, h / 2f + 1f * dp, warnValPaint)
        microPaint.color = Color.parseColor("#EF4444")
        canvas.drawText("QUIT NOW", contentStart + 4f * dp, h / 2f + 12f * dp, microPaint)
        return
      }

      // 3. Dual Side-by-Side Telemetry Columns (DoomScore | Daily Screen Time)
      val rightPad = 9f * dp
      val availW = w - rightPad - contentStart
      val dividerX = contentStart + availW * 0.44f

      // Subtle vertical hairline divider
      canvas.drawLine(dividerX, 11f * dp, dividerX, h - 11f * dp, dividerPaint)

      val valBaseline = h / 2f - 1.5f * dp
      val labelBaseline = h / 2f + 9.2f * dp
      val barY = h / 2f + 12.6f * dp
      val barH = 2.2f * dp

      // Col 1: DoomScore
      val col1W = dividerX - contentStart - 4f * dp
      valPaint.color = Color.WHITE
      canvas.drawText("$score", contentStart, valBaseline, valPaint)

      microPaint.color = doomColor
      val doomTag = if (score >= target) "LIMIT" else "DOOM"
      canvas.drawText(doomTag, contentStart, labelBaseline, microPaint)

      barRect.set(contentStart, barY, contentStart + col1W, barY + barH)
      canvas.drawRoundRect(barRect, barH / 2f, barH / 2f, barTrackPaint)
      barFillPaint.color = doomColor
      barRect.set(contentStart, barY, contentStart + col1W * doomPct.coerceIn(0.08f, 1f), barY + barH)
      canvas.drawRoundRect(barRect, barH / 2f, barH / 2f, barFillPaint)

      // Col 2: Daily Screen Time
      val col2X = dividerX + 5f * dp
      val col2W = (w - rightPad) - col2X
      val timeStr = formatCompactMins(screenMins)
      valPaint.color = Color.WHITE
      canvas.drawText(timeStr, col2X, valBaseline, valPaint)

      microPaint.color = screenColor
      val timeTag = if (screenMins >= screenTarget) "OVER" else "TIME"
      canvas.drawText(timeTag, col2X, labelBaseline, microPaint)

      barRect.set(col2X, barY, col2X + col2W, barY + barH)
      canvas.drawRoundRect(barRect, barH / 2f, barH / 2f, barTrackPaint)
      barFillPaint.color = screenColor
      barRect.set(col2X, barY, col2X + col2W * screenPct.coerceIn(0.08f, 1f), barY + barH)
      canvas.drawRoundRect(barRect, barH / 2f, barH / 2f, barFillPaint)
    }

    private fun loadHadafLogo(ctx: Context): Bitmap? {
      return try {
        val resId = ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName)
        if (resId != 0) BitmapFactory.decodeResource(ctx.resources, resId) else null
      } catch (_: Exception) {
        null
      }
    }
  }
}
