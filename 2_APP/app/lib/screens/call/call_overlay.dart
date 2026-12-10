import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:provider/provider.dart';

import '../../widgets/common.dart';
import 'call_controller.dart';

/// 웹 call-overlay: 상대 · 상태 · 음소거 / 종료(거절·취소) / 받기 · 안내 문구.
class CallOverlay extends StatelessWidget {
  const CallOverlay({super.key});

  @override
  Widget build(BuildContext context) {
    final call = context.watch<CallController>();
    if (call.call == null) return const SizedBox.shrink();
    Widget control(IconData icon, String label, Color color, VoidCallback onTap, {bool pressed = false}) => Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Material(
              color: pressed ? Colors.white : color,
              shape: const CircleBorder(),
              child: InkWell(
                customBorder: const CircleBorder(),
                onTap: onTap,
                child: SizedBox(width: 62, height: 62, child: Icon(icon, color: pressed ? Colors.black87 : Colors.white, size: 28)),
              ),
            ),
            const SizedBox(height: 8),
            Text(label, style: const TextStyle(color: Colors.white, fontSize: 13)),
          ]),
        );
    return Positioned.fill(
      child: Material(
        color: const Color(0xEE10141B),
        child: SafeArea(
          child: Stack(children: [
            // 상대 음성 재생용(화면에는 보이지 않음).
            SizedBox(width: 1, height: 1, child: RTCVideoView(call.remoteRenderer)),
            Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: Colors.white24, width: 2)),
                    child: Avatar(name: call.peerName, size: 112),
                  ),
                  const SizedBox(height: 18),
                  Text(call.peerName, style: const TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 6),
                  Text(call.statusText, style: const TextStyle(color: Colors.white70, fontSize: 15)),
                  const SizedBox(height: 36),
                  Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                    if (call.phase != 'incoming')
                      control(Icons.mic_off_outlined, call.muted ? '음소거 해제' : '음소거', Colors.white24, call.toggleMute, pressed: call.muted),
                    control(Icons.call_end, call.hangupLabel, const Color(0xFFE53935), call.hangUp),
                    if (call.phase == 'incoming') control(Icons.call, '받기', const Color(0xFF4FAE4E), call.accept),
                  ]),
                  const SizedBox(height: 32),
                  const SizedBox(
                    width: 340,
                    child: Text(
                      '음성은 암호화되어 브라우저끼리 전송되며, 서버는 연결 신호만 중계하고 음성을 저장하지 않습니다.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: Colors.white54, fontSize: 12.5, height: 1.5),
                    ),
                  ),
                ]),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}
