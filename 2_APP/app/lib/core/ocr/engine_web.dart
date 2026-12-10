import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'package:image/image.dart' as img;
import 'package:web/web.dart' as web;

// 웹: 기존 웹과 같은 tesseract.js(같은 서버 vendor/tesseract/, CSP 'self' + wasm-unsafe-eval).
// 엔진은 인식 한 번마다 만들고 끝나면 종료한다(메모리 약 30MB를 붙잡아 두지 않음).
bool get ocrAvailable => true;

const _timeLimit = Duration(minutes: 2);
Future<JSObject>? _engine;

String _asset(String path) => Uri.base.resolve('vendor/tesseract/$path').toString();

Future<JSObject> _loadEngine() {
  final existing = globalContext['Tesseract'];
  if (existing != null) return Future.value(existing as JSObject);
  return _engine ??= () {
    final completer = Completer<JSObject>();
    final script = web.HTMLScriptElement()..src = _asset('tesseract.min.js');
    script.onload = (web.Event _) {
      final engine = globalContext['Tesseract'];
      engine == null ? completer.completeError(StateError('글자 인식 엔진을 불러오지 못했습니다.')) : completer.complete(engine as JSObject);
    }.toJS;
    script.onerror = (web.Event _) {
      _engine = null;
      script.remove();
      completer.completeError(StateError('글자 인식 엔진을 불러오지 못했습니다.'));
    }.toJS;
    web.document.head!.append(script);
    return completer.future;
  }();
}

/// 흑백·대비 늘리기, 긴 변 1600px(웹 prepare와 같음).
String _prepare(Uint8List photo) {
  var image = img.decodeImage(photo);
  if (image == null) throw StateError('사진을 읽지 못했습니다.');
  final longest = image.width > image.height ? image.width : image.height;
  if (longest > 1600) {
    image = image.width >= image.height ? img.copyResize(image, width: 1600) : img.copyResize(image, height: 1600);
  }
  image = img.grayscale(image);
  image = img.normalize(image, min: 0, max: 255);
  return 'data:image/png;base64,${base64Encode(img.encodePng(image))}';
}

(Future<String>, void Function()) recognizeText(Uint8List photo, void Function(double progress) onProgress) {
  JSObject? worker;
  var cancelled = false;
  void stop() {
    cancelled = true;
    final current = worker;
    worker = null;
    if (current != null) (current.callMethod<JSPromise>('terminate'.toJS)).toDart.ignore();
  }

  Future<String> run() async {
    final tesseract = await _loadEngine();
    if (cancelled) throw StateError('cancelled');
    final options = JSObject()
      ..['workerPath'] = _asset('worker.min.js').toJS
      ..['corePath'] = _asset('core').toJS
      ..['langPath'] = _asset('lang').toJS
      ..['workerBlobURL'] = false.toJS // CSP: blob: 작업자 금지, 같은 출처 파일만
      ..['logger'] = ((JSObject message) {
        final status = (message['status'] as JSString?)?.toDart;
        final progress = (message['progress'] as JSNumber?)?.toDartDouble ?? 0;
        // 준비(엔진·데이터 받기)는 앞 30%, 실제 인식은 뒤 70%로 보여 준다.
        onProgress(status == 'recognizing text' ? .3 + progress * .7 : progress * .3);
      }).toJS;
    // OEM.LSTM_ONLY = 1
    worker = await tesseract.callMethod<JSPromise<JSObject>>('createWorker'.toJS, 'kor'.toJS, 1.toJS, options).toDart;
    if (cancelled) {
      stop();
      throw StateError('cancelled');
    }
    try {
      final result = await worker!.callMethod<JSPromise<JSObject>>('recognize'.toJS, _prepare(photo).toJS).toDart;
      return ((result['data'] as JSObject)['text'] as JSString).toDart;
    } finally {
      stop();
    }
  }

  final future = run().timeout(_timeLimit, onTimeout: () {
    stop();
    throw StateError('timeout');
  });
  return (future, stop);
}
