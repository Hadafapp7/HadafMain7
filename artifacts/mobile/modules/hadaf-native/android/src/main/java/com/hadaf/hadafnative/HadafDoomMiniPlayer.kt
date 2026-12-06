package com.hadaf.hadafnative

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
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * HadafDoomMiniPlayer
 *
 * Unique, opaque Black & White floating DoomScore pill inspired by MediaFloat's
 * edge-snapping floating capsule:
 *   - Appears ONLY on doomscrolling social media apps (Instagram, Snapchat, YouTube, TikTok, etc.)
 *   - Opaque obsidian (#0A0A0A) capsule with crisp dynamic-color border, Hadaf logo emblem,
 *     animated circular DoomScore ring, bold tabular score, and 4-bar signal meter
 *   - Smoothly transitions color from Emerald Green -> Amber -> Crimson Red based on DoomScore
 *   - During the 1-minute quit warning, pulses red with a live "QUIT 0:XX" countdown
 *   - Draggable anywhere vertically with smooth spring snap to left/right edge
 *   - Intentionally has NO cancel/close button
 */
class HadafDoomMiniPlayer(private val context: Context) {

  private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
  private val mainHandler = Handler(Looper.getMainLooper())
  private var pillView: DoomPillCanvasView? = null
  private var layoutParams: WindowManager.LayoutParams? = null
  private var isAttached = false

  private var currentScore: Int = 0
  private var currentTarget: Int = 60
  private var warningSecondsLeft: Int = 0
  private var currentAccentColor: Int = Color.parseColor("#22C55E")
  private var colorAnimator: ValueAnimator? = null
  private var snapAnimator: ValueAnimator? = null

  private val evaluator = ArgbEvaluator()
  private val dp = context.resources.displayMetrics.density
  private val screenW = context.resources.displayMetrics.widthPixels
  private val screenH = context.resources.displayMetrics.heightPixels

  fun showOrUpdate(score: Int, target: Int, warningSecsLeft: Int) {
    mainHandler.post {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(context)) {
        return@post
      }

      currentScore = score.coerceIn(0, 100)
      currentTarget = target.coerceIn(10, 90)
      warningSecondsLeft = max(0, warningSecsLeft)

      val targetColor = computeAccentColor(currentScore, currentTarget, warningSecondsLeft > 0)
      animateAccentColor(targetColor)

      if (!isAttached) {
        attachView()
      }
      pillView?.updateState(currentScore, currentTarget, warningSecondsLeft, currentAccentColor)
    }
  }

  fun hide() {
    mainHandler.post {
      if (!isAttached) return@post
      try {
        colorAnimator?.cancel()
        snapAnimator?.cancel()
        pillView?.let { windowManager.removeViewImmediate(it) }
      } catch (_: Exception) {}
      pillView = null
      isAttached = false
    }
  }

  private fun computeAccentColor(score: Int, target: Int, isWarning: Boolean): Int {
    if (isWarning) return Color.parseColor("#EF4444")
    val green = Color.parseColor("#22C55E")
    val amber = Color.parseColor("#F59E0B")
    val red = Color.parseColor("#EF4444")

    val ratio = (score.toFloat() / max(1, target).toFloat()).coerceIn(0f, 1.25f)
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
        pillView?.updateState(currentScore, currentTarget, warningSecondsLeft, currentAccentColor)
      }
      start()
    }
  }

  private fun attachView() {
    val view = DoomPillCanvasView(context)
    val pillW = (138 * dp).toInt()
    val pillH = (48 * dp).toInt()

    val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    } else {
      @Suppress("DEPRECATION")
      WindowManager.LayoutParams.TYPE_PHONE
    }

    val params = WindowManager.LayoutParams(
      pillW,
      pillH,
      overlayType,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
        WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = screenW - pillW - (12 * dp).toInt()
      y = (screenH * 0.22f).toInt()
    }

    setupDragBehavior(view, params, pillW, pillH)

    try {
      windowManager.addView(view, params)
      pillView = view
      layoutParams = params
      isAttached = true
    } catch (_: Exception) {
      isAttached = false
    }
  }

  private fun setupDragBehavior(
    view: View,
    params: WindowManager.LayoutParams,
    pillW: Int,
    pillH: Int
  ) {
    var initX = 0
    var initY = 0
    var touchStartX = 0f
    var touchStartY = 0f

    view.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          snapAnimator?.cancel()
          initX = params.x
          initY = params.y
          touchStartX = event.rawX
          touchStartY = event.rawY
          true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = (event.rawX - touchStartX).toInt()
          val dy = (event.rawY - touchStartY).toInt()
          params.x = (initX + dx).coerceIn(0, screenW - pillW)
          params.y = (initY + dy).coerceIn((36 * dp).toInt(), screenH - pillH - (64 * dp).toInt())
          if (isAttached) {
            try {
              windowManager.updateViewLayout(view, params)
            } catch (_: Exception) {}
          }
          true
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          val margin = (10 * dp).toInt()
          val mid = screenW / 2
          val targetX = if (params.x + pillW / 2 < mid) margin else (screenW - pillW - margin)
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
                    windowManager.updateViewLayout(view, params)
                  } catch (_: Exception) {}
                }
              }
              start()
            }
          }
          true
        }
        else -> false
      }
    }
  }

  /**
   * Custom hardware-accelerated Canvas View for zero-glitch rendering:
   *  - Opaque obsidian pill (#0B0B0D) with soft shadow & dynamic-color outer border
   *  - Left: Hadaf emblem inside a live circular DoomScore progress ring
   *  - Center: Crisp white tabular DoomScore (or pulsing QUIT 0:XX during warning)
   *  - Right: 4-bar kinetic intensity equalizer reflecting DoomScore level
   */
  private class DoomPillCanvasView(ctx: Context) : View(ctx) {
    private val dp = ctx.resources.displayMetrics.density

    private var score: Int = 0
    private var target: Int = 60
    private var warningSecs: Int = 0
    private var accentColor: Int = Color.parseColor("#22C55E")

    private val logoBitmap: Bitmap? = loadHadafLogo(ctx)

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#0A0A0A") // Strictly opaque Black
      style = Paint.Style.FILL
    }
    private val innerHighlightPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#1A1A1E")
      style = Paint.Style.FILL
    }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2.2f * dp
    }
    private val ringTrackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#27272A")
      style = Paint.Style.STROKE
      strokeWidth = 2.6f * dp
      strokeCap = Paint.Cap.ROUND
    }
    private val ringProgressPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2.8f * dp
      strokeCap = Paint.Cap.ROUND
    }
    private val scorePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 14.5f, ctx.resources.displayMetrics)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    private val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#A1A1AA")
      textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 8.2f, ctx.resources.displayMetrics)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      letterSpacing = 0.08f
    }
    private val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
    }
    private val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    private val pillRect = RectF()
    private val ringRect = RectF()
    private val logoRect = RectF()
    private val barRect = RectF()

    init {
      elevation = 10f * dp
    }

    fun updateState(s: Int, t: Int, warn: Int, color: Int) {
      score = s
      target = t
      warningSecs = warn
      accentColor = color
      invalidate()
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val w = width.toFloat()
      val h = height.toFloat()
      val pad = 2f * dp
      val radius = (h - pad * 2) / 2f

      // 1. Opaque obsidian capsule background
      pillRect.set(pad, pad, w - pad, h - pad)
      canvas.drawRoundRect(pillRect, radius, radius, bgPaint)

      // 2. Dynamic-color outer border (smooth Green -> Amber -> Red)
      borderPaint.color = accentColor
      canvas.drawRoundRect(pillRect, radius, radius, borderPaint)

      // 3. Left circular Hadaf Logo + DoomScore Progress Ring
      val ringCenterX = pad + radius
      val ringCenterY = h / 2f
      val ringR = 15.5f * dp

      canvas.drawCircle(ringCenterX, ringCenterY, ringR - 2.2f * dp, innerHighlightPaint)

      ringRect.set(ringCenterX - ringR, ringCenterY - ringR, ringCenterX + ringR, ringCenterY + ringR)
      canvas.drawArc(ringRect, 0f, 360f, false, ringTrackPaint)

      val pct = if (warningSecs > 0) {
        (warningSecs.toFloat() / 60f).coerceIn(0f, 1f)
      } else {
        (score.toFloat() / max(1, target).toFloat()).coerceIn(0.06f, 1f)
      }
      ringProgressPaint.color = accentColor
      canvas.drawArc(ringRect, -90f, 360f * pct, false, ringProgressPaint)

      // Draw Hadaf logo inside the ring (or crisp white H target emblem fallback)
      val logoHalf = 9.5f * dp
      if (logoBitmap != null) {
        logoRect.set(
          ringCenterX - logoHalf,
          ringCenterY - logoHalf,
          ringCenterX + logoHalf,
          ringCenterY + logoHalf
        )
        canvas.drawBitmap(logoBitmap, null, logoRect, logoPaint)
      } else {
        val emblemPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
          color = Color.WHITE
          textSize = 11f * dp
          typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
          textAlign = Paint.Align.CENTER
        }
        canvas.drawText("H", ringCenterX, ringCenterY + 4f * dp, emblemPaint)
      }

      // 4. Center text: DoomScore or Warning Countdown
      val textStartX = ringCenterX + ringR + 8f * dp
      if (warningSecs > 0) {
        scorePaint.color = Color.parseColor("#FCA5A5")
        val secStr = String.format("0:%02d", warningSecs)
        canvas.drawText(secStr, textStartX, h / 2f + 1f * dp, scorePaint)
        subPaint.color = Color.parseColor("#EF4444")
        canvas.drawText("QUIT NOW", textStartX, h / 2f + 12f * dp, subPaint)
      } else {
        scorePaint.color = Color.WHITE
        canvas.drawText("$score", textStartX, h / 2f + 1f * dp, scorePaint)
        subPaint.color = accentColor
        val label = when {
          score >= target -> "LIMIT"
          score >= (target * 0.65f) -> "HIGH"
          else -> "DOOM"
        }
        canvas.drawText(label, textStartX, h / 2f + 12f * dp, subPaint)
      }

      // 5. Right 4-bar intensity equalizer (creative non-basic visual pulse)
      val barW = 3f * dp
      val barGap = 2.5f * dp
      val barsRight = w - 13f * dp
      val baseBottom = h / 2f + 10f * dp
      val heights = floatArrayOf(6f * dp, 10f * dp, 14f * dp, 19f * dp)
      val activeBars = when {
        warningSecs > 0 -> 4
        else -> min(4, max(1, ((score.toFloat() / max(1, target).toFloat()) * 4f).toInt() + 1))
      }

      for (i in 0 until 4) {
        val bx = barsRight - (3 - i) * (barW + barGap) - barW
        val bh = heights[i]
        barPaint.color = if (i < activeBars) accentColor else Color.parseColor("#2E2E33")
        barRect.set(bx, baseBottom - bh, bx + barW, baseBottom)
        canvas.drawRoundRect(barRect, 1.5f * dp, 1.5f * dp, barPaint)
      }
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
