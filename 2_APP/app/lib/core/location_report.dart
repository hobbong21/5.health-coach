// 안심 케어 대상자의 위치 보고: 나를 모니터링하는 보호자 중 위치 공유를 켠 연결이 있을 때만,
// 앱을 켜 둔 동안 5분마다 최근 위치 1곳을 서버로 보낸다(서버도 최근 1곳만 보관).
// 앱이 꺼져 있을 때 보내는 백그라운드 위치는 아직 없다(출시 전 OS별 권한 · 심사 대응 필요).
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

import 'api.dart';

class LocationReporter {
  LocationReporter._();
  static final instance = LocationReporter._();

  /// 화면에 보여 줄 상태 문구(마지막으로 보낸 시각 · 권한 문제).
  final status = ValueNotifier<String?>(null);
  Timer? _timer;
  bool _sharing = false;

  /// 로그인 · 연결 변경 때 호출: 위치 공유 연결이 있으면 주기 보고를 켜고, 없으면 끈다.
  Future<void> refresh(ApiClient api) async {
    try {
      final data = await api.get('/monitor/watchers') as Map;
      _sharing = (data['watchers'] as List).cast<Map>().any((link) => link['status'] == 'active' && (link['share'] as Map)['location'] == true);
    } catch (_) {
      _sharing = false;
    }
    _timer?.cancel();
    _timer = null;
    if (!_sharing) {
      status.value = null;
      return;
    }
    await reportNow(api);
    _timer = Timer.periodic(const Duration(minutes: 5), (_) => reportNow(api));
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
    _sharing = false;
    status.value = null;
  }

  /// 지금 위치(위도, 경도). 권한이 없거나 브라우저가 막으면 null.
  Future<(double, double)?> current() async {
    final position = await _position();
    return position == null ? null : (position.latitude, position.longitude);
  }

  Future<Position?> _position() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        status.value = '위치 서비스가 꺼져 있습니다';
        return null;
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
      if (permission == LocationPermission.denied || permission == LocationPermission.deniedForever) {
        status.value = '위치 권한이 없어 보내지 못했습니다. 설정에서 허용해 주세요';
        return null;
      }
      return await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 20)));
    } catch (_) {
      // 웹은 https(또는 localhost)에서만 위치를 읽을 수 있다.
      status.value = kIsWeb ? '이 주소(http)에서는 브라우저가 위치를 막습니다. 앱이나 https 주소에서 보내집니다' : '위치를 읽지 못했습니다';
      return null;
    }
  }

  Future<void> reportNow(ApiClient api) async {
    final position = await _position();
    if (position == null) return;
    try {
      final result = await api.post('/monitor/location', {
        'lat': position.latitude,
        'lng': position.longitude,
        'accuracy': position.accuracy,
        // 초속 0.5m(느리게 걷기) 넘으면 이동 중으로 본다.
        'moving': position.speed > 0.5,
      }) as Map;
      final now = DateTime.now();
      status.value = result['stored'] == true ? '${now.hour}:${now.minute.toString().padLeft(2, '0')}에 위치를 보냈습니다' : '위치 공유가 꺼져 있습니다';
    } catch (_) {
      status.value = '위치를 보내지 못했습니다(서버 연결 확인)';
    }
  }
}
