/// 웹이 아닐 때: 평문 저장소를 쓰지 않는다(키체인·키스토어 사용).
bool get plainStoreNeeded => false;
String? plainRead(String key) => null;
void plainWrite(String key, String? value) {}
