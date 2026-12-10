import 'package:flutter/foundation.dart';

/// 서버 주소.
/// - 웹: 화면을 내려 준 서버(같은 출처). 백엔드 `sameOrigin` 검사를 그대로 통과한다.
/// - 앱: `--dart-define=GPASS_API=https://g-pass.site` 로 지정. 없으면 개발용 로컬 서버.
///   (Android 에뮬레이터에서 PC의 127.0.0.1은 10.0.2.2)
class AppConfig {
  static const String _override = String.fromEnvironment('GPASS_API');

  static String get baseUrl {
    if (_override.isNotEmpty) {
      return _override.endsWith('/') ? _override.substring(0, _override.length - 1) : _override;
    }
    if (kIsWeb) return Uri.base.origin;
    if (defaultTargetPlatform == TargetPlatform.android) return 'http://10.0.2.2:4173';
    return 'http://127.0.0.1:4173';
  }
}
