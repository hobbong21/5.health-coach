import 'package:flutter/material.dart';

import 'screens/legal/legal_screens.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:provider/provider.dart';

import 'core/session.dart';
import 'core/theme.dart';
import 'screens/shell/messenger_shell.dart';
import 'screens/login_screen.dart';

/// 화면 어디서든(통화 등) 짧은 안내를 띄운다(웹 showToast).
final appMessenger = GlobalKey<ScaffoldMessengerState>();

void showAppToast(String message) {
  appMessenger.currentState
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

/// 눌러서 화면을 여는 알림(닥터 메시지 등).
void showAppNotice(String message, {required String actionLabel, required VoidCallback onAction}) {
  appMessenger.currentState
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      content: Row(children: [
        const Icon(Icons.medical_services_outlined, color: Colors.white, size: 20),
        const SizedBox(width: 10),
        Expanded(child: Text(message, maxLines: 2, overflow: TextOverflow.ellipsis)),
      ]),
      behavior: SnackBarBehavior.floating,
      duration: const Duration(seconds: 8),
      action: SnackBarAction(label: actionLabel, onPressed: onAction),
    ));
}

void main() {
  runApp(ChangeNotifierProvider(create: (_) => AppSession()..init(), child: const GpassApp()));
}

class GpassApp extends StatelessWidget {
  const GpassApp({super.key});

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    return MaterialApp(
      title: 'Gpass',
      debugShowCheckedModeBanner: false,
      scaffoldMessengerKey: appMessenger,
      theme: buildTheme(dark: false, accent: session.accent),
      darkTheme: buildTheme(dark: true, accent: session.accent),
      themeMode: session.themeMode,
      locale: const Locale('ko'),
      supportedLocales: const [Locale('ko'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: switch (session.status) {
        SessionStatus.loading => const Scaffold(body: Center(child: CircularProgressIndicator())),
        SessionStatus.signedOut => const LoginScreen(),
        // 계정이 바뀌면 화면 상태를 새로 만든다.
        SessionStatus.signedIn => ConsentGate(key: ValueKey('consent-${session.userId}'), child: MessengerShell(key: ValueKey(session.userId))),
      },
    );
  }
}
