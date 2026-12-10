import 'package:flutter/material.dart';
import 'package:speech_to_text/speech_to_text.dart';

import '../main.dart' show showAppToast;

/// 말로 묻기: 누르면 듣고, 알아들은 글자를 [onText]로 계속 넘긴다(한국어).
/// 앱은 기기 음성 인식, 웹은 브라우저 음성 인식(https 또는 localhost에서만)을 쓴다.
class VoiceButton extends StatefulWidget {
  const VoiceButton({super.key, required this.onText, this.onDone, this.color});
  final ValueChanged<String> onText;
  final VoidCallback? onDone;
  final Color? color;

  @override
  State<VoiceButton> createState() => _VoiceButtonState();
}

class _VoiceButtonState extends State<VoiceButton> {
  static final _speech = SpeechToText();
  static bool? _ready;
  bool listening = false;

  Future<void> toggle() async {
    if (listening) {
      await _speech.stop();
      if (mounted) setState(() => listening = false);
      widget.onDone?.call();
      return;
    }
    _ready ??= await _speech.initialize(
      onStatus: (status) {
        if ((status == 'done' || status == 'notListening') && mounted && listening) {
          setState(() => listening = false);
          widget.onDone?.call();
        }
      },
      onError: (_) {
        if (mounted) setState(() => listening = false);
      },
    ).catchError((_) => false);
    if (!mounted) return;
    if (_ready != true) {
      _ready = null; // 권한을 바꾸고 다시 누를 수 있게
      showAppToast('음성 인식을 쓸 수 없습니다. 마이크 권한을 확인해 주세요(웹은 https 주소에서만 됩니다).');
      return;
    }
    setState(() => listening = true);
    await _speech.listen(
      onResult: (result) => widget.onText(result.recognizedWords),
      listenOptions: SpeechListenOptions(localeId: 'ko_KR', partialResults: true, listenFor: const Duration(seconds: 30), pauseFor: const Duration(seconds: 3)),
    );
  }

  @override
  void dispose() {
    if (listening) _speech.stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: listening ? '그만 듣기' : '말로 묻기',
        onPressed: toggle,
        style: listening ? IconButton.styleFrom(backgroundColor: Colors.red.withValues(alpha: .12)) : null,
        icon: Icon(listening ? Icons.graphic_eq : Icons.mic_none, color: listening ? Colors.red : widget.color),
      );
}
