import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

import 'config.dart';
import 'plain_store_stub.dart' if (dart.library.js_interop) 'plain_store_web.dart';

/// 서버 오류 형식 `{ statusCode, message, error: { code, message } }`를 읽는다.
class ApiException implements Exception {
  ApiException(this.status, this.code, this.message);

  factory ApiException.from(int status, dynamic data) {
    String code = 'error';
    String message = '요청을 처리하지 못했습니다 ($status)';
    if (data is Map) {
      final error = data['error'];
      if (error is Map) {
        code = '${error['code'] ?? code}';
        message = '${error['message'] ?? data['message'] ?? message}';
      } else if (data['message'] != null) {
        message = '${data['message']}';
      }
    }
    return ApiException(status, code, message);
  }

  final int status;
  final String code;
  final String message;

  @override
  String toString() => message;
}

/// 기기 안 저장소(앱: 키체인·키스토어, 웹: 암호화된 localStorage).
class LocalStore {
  static const _storage = FlutterSecureStorage();
  Future<String?> read(String key) async => plainStoreNeeded ? plainRead(key) : _storage.read(key: key);
  Future<void> write(String key, String? value) async {
    if (plainStoreNeeded) return plainWrite(key, value);
    value == null ? await _storage.delete(key: key) : await _storage.write(key: key, value: value);
  }
}

/// REST 클라이언트. 앱 방식 인증(Bearer 15분 + 1회용 refreshToken 14일)을 쓴다.
class ApiClient {
  ApiClient(this.store);

  final LocalStore store;
  final http.Client _http = http.Client();
  String? accessToken;
  String? refreshToken;

  /// 갱신까지 실패해 다시 로그인해야 할 때.
  void Function()? onSessionExpired;

  Future<void> loadTokens() async {
    accessToken = await store.read('accessToken');
    refreshToken = await store.read('refreshToken');
  }

  Future<void> saveTokens(Map data) async {
    accessToken = data['accessToken'] as String?;
    refreshToken = (data['refreshToken'] as String?) ?? refreshToken;
    await store.write('accessToken', accessToken);
    await store.write('refreshToken', refreshToken);
  }

  Future<void> clearTokens() async {
    accessToken = null;
    refreshToken = null;
    await store.write('accessToken', null);
    await store.write('refreshToken', null);
  }

  Future<dynamic> get(String path) => _send('GET', path);
  Future<dynamic> post(String path, [Object? body, Map<String, String>? headers]) =>
      _send('POST', path, body: body ?? const {}, headers: headers);
  Future<dynamic> put(String path, Object body) => _send('PUT', path, body: body);
  Future<dynamic> patch(String path, Object body) => _send('PATCH', path, body: body);
  Future<dynamic> delete(String path, {Map<String, String>? headers}) => _send('DELETE', path, headers: headers);

  /// 파일 올리기(본문이 파일 바이트 그대로). 결과는 JSON.
  Future<dynamic> upload(String path, List<int> bytes, String mime, String filename) =>
      _raw('POST', path, bytes: bytes, headers: {'Content-Type': mime, 'x-filename': Uri.encodeComponent(filename)});

  /// 파일 올리기 + 추가 헤더(예: 복약 사진의 x-doses).
  Future<dynamic> uploadWith(String path, List<int> bytes, String mime, Map<String, String> headers) =>
      _raw('POST', path, bytes: bytes, headers: {'Content-Type': mime, ...headers});

  /// 파일 받기(바이트 그대로).
  Future<List<int>> getBytes(String path) async => await _raw('GET', path, binary: true) as List<int>;

  Future<dynamic> _raw(String method, String path, {List<int>? bytes, Map<String, String>? headers, bool binary = false, bool retry = true}) async {
    final request = http.Request(method, Uri.parse('${AppConfig.baseUrl}/api$path'));
    if (bytes != null) request.bodyBytes = bytes;
    if (headers != null) request.headers.addAll(headers);
    if (accessToken != null) request.headers['Authorization'] = 'Bearer $accessToken';
    final http.Response response;
    try {
      response = await http.Response.fromStream(await _http.send(request).timeout(const Duration(seconds: 60)));
    } on TimeoutException {
      throw ApiException(0, 'timeout', '서버 응답이 없습니다');
    } catch (_) {
      throw ApiException(0, 'network', '서버에 연결할 수 없습니다 (${AppConfig.baseUrl})');
    }
    if (response.statusCode == 401 && retry && refreshToken != null && await refresh()) {
      return _raw(method, path, bytes: bytes, headers: headers, binary: binary, retry: false);
    }
    if (response.statusCode >= 400 || !binary) {
      dynamic data;
      try {
        data = jsonDecode(utf8.decode(response.bodyBytes));
      } catch (_) {
        data = null;
      }
      if (response.statusCode >= 400) throw ApiException.from(response.statusCode, data);
      return data;
    }
    return response.bodyBytes;
  }

  // 로그인·갱신 같은 경로는 401이어도 갱신을 시도하지 않는다.
  static const _noRefresh = ['/auth/login', '/auth/refresh', '/auth/signup', '/auth/otp', '/auth/password'];

  Future<dynamic> _send(String method, String path, {Object? body, Map<String, String>? headers, bool retry = true}) async {
    final request = http.Request(method, Uri.parse('${AppConfig.baseUrl}/api$path'));
    request.headers['Accept'] = 'application/json';
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    if (accessToken != null) request.headers['Authorization'] = 'Bearer $accessToken';
    if (headers != null) request.headers.addAll(headers);

    final http.Response response;
    try {
      response = await http.Response.fromStream(await _http.send(request).timeout(const Duration(seconds: 20)));
    } on TimeoutException {
      throw ApiException(0, 'timeout', '서버 응답이 없습니다');
    } catch (_) {
      throw ApiException(0, 'network', '서버에 연결할 수 없습니다 (${AppConfig.baseUrl})');
    }

    if (response.statusCode == 401 && retry && refreshToken != null && !_noRefresh.any(path.startsWith)) {
      if (await refresh()) return _send(method, path, body: body, headers: headers, retry: false);
      await clearTokens();
      onSessionExpired?.call();
    }

    final text = utf8.decode(response.bodyBytes);
    dynamic data;
    if (text.isNotEmpty) {
      try {
        data = jsonDecode(text);
      } catch (_) {
        data = text;
      }
    }
    if (response.statusCode >= 400) throw ApiException.from(response.statusCode, data);
    return data;
  }

  Future<bool>? _refreshing;

  /// 동시에 여러 요청이 401을 받아도 갱신은 한 번만(갱신 토큰은 1회용).
  Future<bool> refresh() => _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<bool> _doRefresh() async {
    final token = refreshToken;
    if (token == null) return false;
    try {
      final data = await _send('POST', '/auth/refresh', body: {'refreshToken': token}, retry: false);
      if (data is Map && data['accessToken'] != null) {
        await saveTokens(data);
        return true;
      }
    } catch (_) {}
    return false;
  }
}
