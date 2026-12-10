import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'api.dart';
import 'realtime.dart';

enum SessionStatus { loading, signedOut, signedIn }

/// 웹(app.js defaultSettings)과 같은 화면 설정. 이 기기에만 저장한다.
const defaultSettings = <String, dynamic>{
  'bio': '천천히, 잘 연결되기',
  'lastSeen': 'everyone',
  'notifyMessages': true,
  'notifyGroups': false,
  'notifySound': true,
  'showOnline': true,
  'readReceipts': true,
  'compactList': false,
};

/// 로그인 상태·내 계정·화면 설정을 한곳에서 관리한다.
class AppSession extends ChangeNotifier {
  AppSession() {
    api.onSessionExpired = _expired;
  }

  final LocalStore store = LocalStore();
  late final ApiClient api = ApiClient(store);
  late final Realtime realtime = Realtime(api);

  SessionStatus status = SessionStatus.loading;
  Map<String, dynamic> user = const {};
  ThemeMode themeMode = ThemeMode.light;
  String accent = 'blue';
  Map<String, dynamic> settings = Map.of(defaultSettings);

  /// 간편번호 로그인과 로그인 기기 목록에 쓰는 이 기기(브라우저)의 고정 id.
  String deviceId = '';

  String get userId => '${user['id'] ?? ''}';
  String get displayName => '${user['displayName'] ?? user['name'] ?? ''}';

  Future<void> init() async {
    themeMode = (await store.read('theme')) == 'dark' ? ThemeMode.dark : ThemeMode.light;
    accent = await store.read('accent') ?? 'blue';
    try {
      final saved = jsonDecode(await store.read('settings') ?? '{}');
      if (saved is Map) settings = {...defaultSettings, ...saved.cast<String, dynamic>()};
    } catch (_) {}
    deviceId = await store.read('deviceId') ?? '';
    if (deviceId.isEmpty) {
      final random = Random.secure();
      final hex = List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
      deviceId = '${kIsWeb ? 'web' : 'app'}-$hex';
      await store.write('deviceId', deviceId);
    }
    await api.loadTokens();
    if (api.accessToken == null && api.refreshToken == null) {
      status = SessionStatus.signedOut;
      notifyListeners();
      return;
    }
    try {
      await reloadMe();
      _signedIn();
    } catch (_) {
      await api.clearTokens();
      status = SessionStatus.signedOut;
      notifyListeners();
    }
  }

  Future<void> reloadMe() async {
    final data = await api.get('/auth/me');
    user = Map<String, dynamic>.from((data is Map && data['user'] is Map) ? data['user'] : data as Map);
    notifyListeners();
  }

  void setUser(Map value) {
    user = Map<String, dynamic>.from(value);
    notifyListeners();
  }

  Future<void> loginWithPassword(String identifier, String password) async {
    final data = await api.post('/auth/login/password', {'email': identifier.trim(), 'password': password, 'deviceId': deviceId});
    await _acceptLogin(data);
  }

  Future<void> loginWithOtp(String identifier, String code) async {
    final data = await api.post('/auth/login/otp', {'email': identifier.trim(), 'code': code.trim(), 'deviceId': deviceId});
    await _acceptLogin(data);
  }

  Future<void> loginWithPin(String pin) async {
    final data = await api.post('/auth/login/pin', {'deviceId': deviceId, 'pin': pin.trim()});
    await _acceptLogin(data);
  }

  /// 카카오·구글 키가 없는 개발 서버의 데모 로그인(웹과 같음).
  Future<void> loginWithSocialDemo(String provider) async {
    final data = await api.post('/auth/$provider', {'code': 'demo', 'deviceId': deviceId});
    await _acceptLogin(data);
  }

  Future<void> _acceptLogin(dynamic data) async {
    await api.saveTokens(data as Map);
    user = Map<String, dynamic>.from(data['user'] as Map);
    _signedIn();
  }

  void _signedIn() {
    status = SessionStatus.signedIn;
    realtime.connect();
    notifyListeners();
  }

  Future<void> logout({bool all = false}) async {
    try {
      await api.post('/auth/logout', all ? {'all': true} : {'deviceId': deviceId});
    } catch (_) {}
    await _clear();
  }

  Future<void> _expired() async => _clear();

  Future<void> _clear() async {
    realtime.disconnect();
    await api.clearTokens();
    user = const {};
    status = SessionStatus.signedOut;
    notifyListeners();
  }

  Future<void> setThemeMode(ThemeMode mode) async {
    themeMode = mode;
    notifyListeners();
    await store.write('theme', mode == ThemeMode.dark ? 'dark' : 'light');
  }

  Future<void> toggleTheme() => setThemeMode(themeMode == ThemeMode.dark ? ThemeMode.light : ThemeMode.dark);

  Future<void> setAccent(String value) async {
    accent = value;
    notifyListeners();
    await store.write('accent', value);
  }

  bool flag(String key) => settings[key] == true;

  Future<void> setSetting(String key, dynamic value) async {
    settings = {...settings, key: value};
    notifyListeners();
    await store.write('settings', jsonEncode(settings));
  }

  /// 웹의 '브라우저 표시 설정 초기화'.
  Future<void> resetSettings() async {
    settings = Map.of(defaultSettings);
    accent = 'blue';
    themeMode = ThemeMode.light;
    notifyListeners();
    await store.write('settings', jsonEncode(settings));
    await store.write('accent', accent);
    await store.write('theme', 'light');
  }

  int get settingsBytes => utf8.encode(jsonEncode({...settings, 'accent': accent})).length;
}
