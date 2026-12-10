import 'package:web/web.dart' as web;

/// 임시(테스트): http://192.168.x.x 처럼 보안 컨텍스트가 아니면 브라우저 암호화(WebCrypto)를 못 써서
/// flutter_secure_storage가 실패한다. 그때만 localStorage에 그대로 저장한다. https·localhost에서는 쓰지 않는다.
bool get plainStoreNeeded => !web.window.isSecureContext;
String? plainRead(String key) => web.window.localStorage.getItem('gpass.$key');
void plainWrite(String key, String? value) =>
    value == null ? web.window.localStorage.removeItem('gpass.$key') : web.window.localStorage.setItem('gpass.$key', value);
