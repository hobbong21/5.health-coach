import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import '../../core/session.dart';
import '../shell/messenger_controller.dart';

/// 1:1 음성 통화(웹 app.js의 통화 부분을 그대로 옮김). 한 번에 하나만.
/// 서버는 연결 신호(call:*)만 중계하고 음성은 기기끼리 암호화되어 오간다.
/// phase: outgoing → (상대 수락) connecting → active (불안정하면 unstable) / 받는 쪽은 incoming → connecting → active
class CallController extends ChangeNotifier {
  CallController(this.session, this.notify) {
    final realtime = session.realtime;
    _subscriptions.addAll([
      realtime.on('disconnect').listen((_) {
        // 서버는 신호 연결이 끊긴 통화를 끝내므로 이쪽도 끝낸다.
        if (call == null) return;
        _cleanup();
        notify('서버 연결이 끊어져 통화를 종료했습니다.');
      }),
      realtime.on('call:incoming').listen((event) {
        if (call != null) return;
        final data = event.map;
        call = ActiveCall(
          id: '${data['callId']}',
          conversationId: '${data['conversationId']}',
          peerName: '${(data['caller'] as Map?)?['displayName'] ?? '알 수 없는 사용자'}',
          role: 'callee',
          phase: 'incoming',
        );
        notifyListeners();
      }),
      realtime.on('call:accepted').listen((event) => _onAccepted('${event.map['callId']}')),
      realtime.on('call:signal').listen((event) => _onSignal(event.map)),
      realtime.on('call:ended').listen((event) {
        final current = call;
        if (current == null || current.id != '${event.map['callId']}') return;
        final message = _endMessage(current, '${event.map['reason'] ?? ''}');
        _cleanup();
        if (message != null) notify(message);
      }),
    ]);
  }

  final AppSession session;
  final void Function(String message) notify;
  final _subscriptions = <StreamSubscription>[];
  Map? _rtcConfig;
  ActiveCall? call;
  Timer? _ticker;

  /// 상대 음성을 재생하는 그리기 상자(웹은 숨긴 <video>가 소리를 낸다).
  final remoteRenderer = RTCVideoRenderer();
  bool _rendererReady = false;

  static const _startErrors = {
    'already_in_call': '다른 탭이나 기기에서 이미 통화 중입니다.',
    'busy': '상대가 다른 통화 중입니다.',
    'offline': '상대가 지금 접속해 있지 않아 통화를 걸 수 없습니다.',
    'unsupported': '1:1 대화에서만 음성 통화를 할 수 있습니다.',
    'capacity': '서버의 동시 통화 수가 가득 찼습니다. 잠시 후 다시 시도해 주세요.',
  };

  String get peerName => call?.peerName ?? '';
  String get phase => call?.phase ?? 'idle';
  bool get muted => call?.muted ?? false;

  String get statusText => switch (call?.phase) {
        'outgoing' => call!.id == null ? '마이크 준비 중…' : '호출 중…',
        'incoming' => '음성 통화 수신 중…',
        'connecting' => '연결 중…',
        'active' => _duration(DateTime.now().difference(call!.connectedAt ?? DateTime.now())),
        'unstable' => '연결이 불안정합니다 · 다시 연결하는 중…',
        _ => '',
      };

  String get hangupLabel => call?.phase == 'incoming' ? '거절' : call?.phase == 'outgoing' ? '취소' : '종료';

  static String _duration(Duration value) {
    final seconds = value.inSeconds < 0 ? 0 : value.inSeconds;
    return '${(seconds ~/ 60).toString().padLeft(2, '0')}:${(seconds % 60).toString().padLeft(2, '0')}';
  }

  @override
  void dispose() {
    for (final subscription in _subscriptions) {
      subscription.cancel();
    }
    hangUp();
    if (_rendererReady) remoteRenderer.dispose();
    super.dispose();
  }

  String? _endMessage(ActiveCall ended, String reason) {
    final caller = ended.role == 'caller';
    final duration = ended.connectedAt == null ? null : _duration(DateTime.now().difference(ended.connectedAt!));
    final messages = <String, String?>{
      'declined': caller ? '상대가 통화를 거절했습니다.' : null,
      'missed': caller ? '상대가 응답하지 않았습니다.' : '부재중 통화 · ${ended.peerName}',
      'canceled': caller ? null : '${ended.peerName}님이 통화를 취소했습니다.',
      'answered_elsewhere': '다른 탭에서 통화를 받았습니다.',
      'disconnected': '상대의 연결이 끊어져 통화를 종료했습니다.',
    };
    if (messages.containsKey(reason)) return messages[reason];
    return duration != null ? '통화 종료 · $duration' : '통화가 종료되었습니다.';
  }

  void _cleanup() {
    final ended = call;
    if (ended == null) return;
    call = null;
    _ticker?.cancel();
    _ticker = null;
    final pc = ended.pc;
    if (pc != null) {
      pc.onIceCandidate = null;
      pc.onTrack = null;
      pc.onConnectionState = null;
      pc.close();
    }
    for (final track in ended.stream?.getTracks() ?? <MediaStreamTrack>[]) {
      track.stop();
    }
    ended.stream?.dispose();
    if (_rendererReady) remoteRenderer.srcObject = null;
    notifyListeners();
  }

  void hangUp() {
    final current = call;
    if (current == null) return;
    if (current.id != null) session.realtime.emit('call:end', {'callId': current.id});
    final message = current.connectedAt == null ? null : '통화 종료 · ${_duration(DateTime.now().difference(current.connectedAt!))}';
    _cleanup();
    if (message != null) notify(message);
  }

  void _fail(ActiveCall owner, String message) {
    if (call != owner) return;
    hangUp();
    notify(message);
  }

  Future<MediaStream> _microphone() async {
    try {
      return await navigator.mediaDevices.getUserMedia({
        'audio': {'echoCancellation': true, 'noiseSuppression': true},
        'video': false,
      });
    } catch (error) {
      final text = '$error';
      if (text.contains('NotAllowed') || text.contains('Permission')) throw '마이크 권한이 거부되어 통화를 할 수 없습니다.';
      if (text.contains('NotFound')) throw '사용할 수 있는 마이크가 없습니다.';
      if (kIsWeb && text.contains('mediaDevices')) throw '이 환경에서는 음성 통화를 사용할 수 없습니다. 보안 연결(https) 주소로 열어 주세요.';
      throw '마이크를 열지 못했습니다.';
    }
  }

  /// 마이크를 연다. 그사이 통화가 끝났으면 false.
  Future<bool> _prepareMedia(ActiveCall owner) async {
    _rtcConfig ??= await session.api.get('/rtc-config') as Map;
    if (!_rendererReady) {
      await remoteRenderer.initialize();
      _rendererReady = true;
    }
    final stream = await _microphone();
    if (call != owner) {
      for (final track in stream.getTracks()) {
        track.stop();
      }
      return false;
    }
    for (final track in stream.getAudioTracks()) {
      track.enabled = !owner.muted;
    }
    owner.stream = stream;
    return true;
  }

  Future<RTCPeerConnection> _createPeer(ActiveCall owner) async {
    final pc = await createPeerConnection({'iceServers': _rtcConfig?['iceServers'] ?? []});
    for (final track in owner.stream!.getTracks()) {
      await pc.addTrack(track, owner.stream!);
    }
    pc.onIceCandidate = (candidate) {
      if (call == owner && candidate.candidate != null) {
        session.realtime.emit('call:signal', {'callId': owner.id, 'candidate': candidate.toMap()});
      }
    };
    pc.onTrack = (event) {
      if (event.streams.isNotEmpty && _rendererReady) remoteRenderer.srcObject = event.streams.first;
    };
    pc.onConnectionState = (state) {
      if (call != owner) return;
      if (state == RTCPeerConnectionState.RTCPeerConnectionStateConnected) {
        owner.connectedAt ??= DateTime.now();
        owner.phase = 'active';
        _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) => notifyListeners());
      } else if (state == RTCPeerConnectionState.RTCPeerConnectionStateDisconnected) {
        owner.phase = 'unstable';
      } else if (state == RTCPeerConnectionState.RTCPeerConnectionStateFailed) {
        _fail(owner, '음성 연결에 실패했습니다. 서로 다른 네트워크 사이의 통화에는 중계 서버 설정이 필요합니다.');
        return;
      }
      notifyListeners();
    };
    return pc;
  }

  Future<void> start(Map chat) async {
    if (chat['kind'] != 'direct') {
      notify(_startErrors['unsupported']!);
      return;
    }
    if (call != null) {
      notify('이미 통화 중입니다.');
      return;
    }
    if (!session.realtime.connected) {
      notify('서버에 연결된 뒤 다시 시도해 주세요.');
      return;
    }
    final owner = ActiveCall(conversationId: '${chat['id']}', peerName: chatName(chat), role: 'caller', phase: 'outgoing');
    call = owner;
    notifyListeners();
    try {
      if (!await _prepareMedia(owner)) return;
    } catch (error) {
      if (call == owner) _cleanup();
      notify('$error');
      return;
    }
    final result = await session.realtime.request('call:start', {'conversationId': owner.conversationId});
    if (call != owner) {
      // 서버가 답하기 전에 끊었으면 서버 쪽 통화도 정리한다.
      if (result['callId'] != null) session.realtime.emit('call:end', {'callId': result['callId']});
      return;
    }
    if (result['callId'] == null) {
      _cleanup();
      notify(_startErrors['${result['error']}'] ?? '통화를 시작하지 못했습니다.');
      return;
    }
    owner.id = '${result['callId']}';
    notifyListeners();
  }

  Future<void> accept() async {
    final owner = call;
    if (owner == null || owner.phase != 'incoming') return;
    owner.phase = 'connecting';
    notifyListeners();
    try {
      if (!await _prepareMedia(owner)) return;
    } catch (error) {
      _fail(owner, '$error');
      return;
    }
    final result = await session.realtime.request('call:accept', {'callId': owner.id});
    if (call != owner) return;
    if (result['ok'] != true) {
      _cleanup();
      notify('이미 종료된 통화입니다.');
      return;
    }
    // 다음에 거는 쪽이 offer를 보낸다. 답할 연결을 미리 만든다.
    owner.pc ??= await _createPeer(owner);
  }

  void toggleMute() {
    final current = call;
    if (current == null) return;
    current.muted = !current.muted;
    for (final track in current.stream?.getAudioTracks() ?? <MediaStreamTrack>[]) {
      track.enabled = !current.muted;
    }
    notifyListeners();
  }

  Future<void> _onAccepted(String callId) async {
    final owner = call;
    if (owner == null || owner.id != callId || owner.role != 'caller') return;
    owner.phase = 'connecting';
    notifyListeners();
    try {
      final pc = owner.pc = await _createPeer(owner);
      final offer = await pc.createOffer({});
      await pc.setLocalDescription(offer);
      if (call != owner) return;
      session.realtime.emit('call:signal', {'callId': callId, 'description': {'type': offer.type, 'sdp': offer.sdp}});
    } catch (_) {
      _fail(owner, '통화 연결을 준비하지 못했습니다.');
    }
  }

  Future<void> _onSignal(Map data) async {
    final owner = call;
    if (owner == null || owner.id != '${data['callId']}') return;
    RTCPeerConnection? pc = owner.pc;
    if (pc == null && owner.stream != null) pc = owner.pc = await _createPeer(owner);
    if (pc == null) return;
    try {
      final description = data['description'];
      final candidate = data['candidate'];
      if (description is Map) {
        await pc.setRemoteDescription(RTCSessionDescription('${description['sdp']}', '${description['type']}'));
        owner.remoteSet = true;
        for (final queued in List.of(owner.pendingCandidates)) {
          await pc.addCandidate(queued);
        }
        owner.pendingCandidates.clear();
        if (description['type'] == 'offer') {
          final answer = await pc.createAnswer({});
          await pc.setLocalDescription(answer);
          if (call != owner) return;
          session.realtime.emit('call:signal', {'callId': owner.id, 'description': {'type': answer.type, 'sdp': answer.sdp}});
        }
      } else if (candidate is Map) {
        final ice = RTCIceCandidate('${candidate['candidate']}', candidate['sdpMid'] as String?, (candidate['sdpMLineIndex'] as num?)?.toInt());
        if (owner.remoteSet) {
          await pc.addCandidate(ice);
        } else if (owner.pendingCandidates.length < 64) {
          owner.pendingCandidates.add(ice);
        }
      }
    } catch (_) {
      _fail(owner, '통화 연결 정보를 처리하지 못했습니다.');
    }
  }
}

class ActiveCall {
  ActiveCall({this.id, required this.conversationId, required this.peerName, required this.role, required this.phase});
  String? id;
  final String conversationId;
  final String peerName;
  final String role;
  String phase;
  bool muted = false;
  bool remoteSet = false;
  MediaStream? stream;
  RTCPeerConnection? pc;
  DateTime? connectedAt;
  final pendingCandidates = <RTCIceCandidate>[];
}
