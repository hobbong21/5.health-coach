// 오늘 스마트 디바이스(휴대폰) 사용 시간 읽기. 안드로이드만 자동(사용 기록 접근 허용 필요),
// iOS는 애플이 앱에 사용 시간 수치를 주지 않아 직접 입력, 웹도 직접 입력.
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

class ScreenTime {
  static const _channel = MethodChannel('hc/screen_time');
  static bool get supported => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  /// 오늘 사용 시간(분). 허용 안 됨이면 -1, 읽을 수 없으면 null.
  static Future<int?> todayMinutes() async {
    if (!supported) return null;
    try {
      return await _channel.invokeMethod<int>('todayMinutes');
    } catch (_) {
      return null;
    }
  }

  static Future<void> openSettings() async {
    if (!supported) return;
    try {
      await _channel.invokeMethod('openSettings');
    } catch (_) {}
  }
}
