package site.gpass.gpass

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Process
import android.provider.Settings
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.util.Calendar

// Health Connect 권한 요청(registerForActivityResult)에 FragmentActivity가 필요하다.
// hc/screen_time: 오늘(자정부터) 휴대폰 화면 사용 시간(분). 사용 기록 접근을 허용하지 않았으면 -1.
class MainActivity : FlutterFragmentActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hc/screen_time").setMethodCallHandler { call, result ->
            when (call.method) {
                "todayMinutes" -> result.success(if (hasUsageAccess()) todayMinutes() else -1)
                "openSettings" -> {
                    startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    result.success(true)
                }
                else -> result.notImplemented()
            }
        }
    }

    private fun hasUsageAccess(): Boolean {
        val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        else @Suppress("DEPRECATION") appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    // 앱이 앞에 나와 있던 시간(RESUMED~PAUSED)을 오늘 자정부터 지금까지 더한다.
    private fun todayMinutes(): Int {
        val manager = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val start = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }.timeInMillis
        val now = System.currentTimeMillis()
        val events = manager.queryEvents(start, now)
        val event = UsageEvents.Event()
        val opened = HashMap<String, Long>()
        var total = 0L
        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            when (event.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> opened[event.packageName] = event.timeStamp
                UsageEvents.Event.ACTIVITY_PAUSED -> opened.remove(event.packageName)?.let { total += event.timeStamp - it }
            }
        }
        opened.values.forEach { total += now - it }
        return (total / 60_000L).toInt().coerceIn(0, 1440)
    }
}
