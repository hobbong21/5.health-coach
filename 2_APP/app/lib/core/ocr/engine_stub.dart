import 'dart:typed_data';

bool get ocrAvailable => false;

(Future<String>, void Function()) recognizeText(Uint8List photo, void Function(double progress) onProgress) =>
    (Future.error(StateError('unsupported')), () {});
