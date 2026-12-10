// 휴대폰 건강 데이터(안드로이드 Health Connect · iOS 건강 앱)에서 걸음 수 · 수면 · 운동 시간을 읽는다.
// 웹에서는 지원하지 않는다(health 패키지가 dart:io를 쓰므로 조건부로 불러온다).
export 'health_sync_stub.dart' if (dart.library.io) 'health_sync_io.dart';
