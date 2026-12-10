import 'dart:convert';
import 'dart:typed_data';

import 'package:image/image.dart' as img;
import 'package:image_picker/image_picker.dart';

import 'api.dart';

/// 웹 resizeImageToDataUrl과 같은 규칙: 긴 변을 maxSide로 줄이고, 서버 이미지 한도(256KB)에 맞도록
/// JPEG 품질을 0.85 → 0.4로 낮춰 data URL(340,000자 이하)로 만든다. 고르지 않으면 null.
Future<String?> pickImageDataUrl({int maxSide = 640, ImageSource source = ImageSource.gallery}) async {
  final file = await ImagePicker().pickImage(source: source);
  if (file == null) return null;
  return imageBytesToDataUrl(await file.readAsBytes(), maxSide: maxSide);
}

String imageBytesToDataUrl(Uint8List bytes, {int maxSide = 640}) {
  final decoded = img.decodeImage(bytes);
  if (decoded == null) throw ApiException(0, 'image', '사진을 열지 못했습니다.');
  final longest = decoded.width > decoded.height ? decoded.width : decoded.height;
  final resized = longest > maxSide
      ? img.copyResize(decoded,
          width: decoded.width >= decoded.height ? maxSide : null, height: decoded.height > decoded.width ? maxSide : null)
      : decoded;
  for (final quality in const [85, 70, 55, 40]) {
    final url = 'data:image/jpeg;base64,${base64Encode(img.encodeJpg(resized, quality: quality))}';
    if (url.length <= 340000) return url;
  }
  throw ApiException(0, 'image', '이미지가 너무 큽니다. 더 작은 사진을 골라 주세요.');
}
