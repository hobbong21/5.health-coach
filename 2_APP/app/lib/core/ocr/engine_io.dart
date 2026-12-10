import 'dart:io';
import 'dart:typed_data';

import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';

// 앱(Android·iOS): 기기 안의 ML Kit 한국어 인식. 사진은 임시 파일로만 두고 끝나면 지운다.
bool get ocrAvailable => Platform.isAndroid || Platform.isIOS;

(Future<String>, void Function()) recognizeText(Uint8List photo, void Function(double progress) onProgress) {
  var cancelled = false;
  final recognizer = TextRecognizer(script: TextRecognitionScript.korean);
  Future<String> run() async {
    final file = File('${Directory.systemTemp.path}/gpass-id-${DateTime.now().microsecondsSinceEpoch}.jpg');
    try {
      onProgress(0.1);
      await file.writeAsBytes(photo, flush: true);
      if (cancelled) throw StateError('cancelled');
      final result = await recognizer.processImage(InputImage.fromFilePath(file.path));
      if (cancelled) throw StateError('cancelled');
      onProgress(1);
      return result.text;
    } finally {
      await recognizer.close();
      if (await file.exists()) await file.delete();
    }
  }

  return (run(), () => cancelled = true);
}
