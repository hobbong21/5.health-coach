import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import 'api.dart';
import 'config.dart';

class RealtimeEvent {
  RealtimeEvent(this.name, this.data);
  final String name;
  final dynamic data;

  Map get map => data is Map ? data as Map : const {};
}

/// Socket.IO `/` 네임스페이스(헬스케어커넥트 이벤트). 인증은 HTTP와 같은 Bearer 토큰.
class Realtime {
  Realtime(this.api);

  final ApiClient api;
  io.Socket? _socket;
  final _events = StreamController<RealtimeEvent>.broadcast();

  /// 웹 connection-label과 같은 문구. 연결되면 null(목록 위 줄을 숨김).
  final status = ValueNotifier<String?>('서버 연결 준비 중');
  bool get connected => _socket?.connected ?? false;

  Stream<RealtimeEvent> get events => _events.stream;
  Stream<RealtimeEvent> on(String name) => events.where((event) => event.name == name);

  static const _names = [
    'message:new', 'message:deleted', 'message:notify', 'conversation:new', 'conversation:read',
    'typing', 'relation:updated', 'group:updated', 'consultant:message', 'consultant:read',
    'monitor:alert', 'monitor:invite', 'monitor:link', 'monitor:location',
    'monitor:ack', 'monitor:checkin', 'monitor:checkin-answer', 'monitor:digest', 'monitor:family',
    'call:incoming', 'call:accepted', 'call:signal', 'call:ended',
  ];

  void connect() {
    disconnect();
    final socket = io.io(
      AppConfig.baseUrl,
      io.OptionBuilder()
          .setTransports(['websocket'])
          .disableAutoConnect()
          .enableReconnection()
          .setAuth({'token': api.accessToken ?? ''})
          .build(),
    );
    for (final name in _names) {
      socket.on(name, (data) => _events.add(RealtimeEvent(name, data)));
    }
    // 토큰(15분)이 만료돼 거절되면 갱신한 토큰으로 다시 붙는다.
    socket.onConnectError((_) async {
      if (await api.refresh()) {
        socket.auth = {'token': api.accessToken ?? ''};
      }
    });
    socket.onReconnectAttempt((_) => socket.auth = {'token': api.accessToken ?? ''});
    socket.onConnect((_) => status.value = null);
    socket.onDisconnect((_) {
      status.value = '연결 대기 중…';
      _events.add(RealtimeEvent('disconnect', null));
    });
    socket.onConnectError((_) => status.value = '연결 중…');
    socket.connect();
    _socket = socket;
  }

  void emit(String name, dynamic data) => _socket?.emit(name, data);

  /// 서버 응답(ack)을 기다리는 emit. 시간 안에 답이 없으면 {'error': 'timeout'}.
  Future<Map> request(String name, dynamic data, {Duration timeout = const Duration(seconds: 8)}) {
    final socket = _socket;
    if (socket == null) return Future.value({'error': 'offline'});
    final completer = Completer<Map>();
    socket.emitWithAck(name, data, ack: (response) {
      if (!completer.isCompleted) completer.complete(response is Map ? response : {'error': 'invalid'});
    });
    return completer.future.timeout(timeout, onTimeout: () => {'error': 'timeout'});
  }

  void disconnect() {
    _socket?.dispose();
    _socket = null;
    status.value = '로그인 필요';
  }
}
