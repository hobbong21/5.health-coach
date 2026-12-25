import 'package:flutter/material.dart';

import 'screens/legal/legal_screens.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:provider/provider.dart';

import 'core/brand.dart';
import 'core/session.dart';
import 'core/theme.dart';
import 'screens/shell/messenger_shell.dart';
import 'screens/login_screen.dart';

/// 화면 어디서든(통화 등) 짧은 안내를 띄운다(웹 showToast).
final appMessenger = GlobalKey<ScaffoldMessengerState>();
final appNavigator = GlobalKey<NavigatorState>();

void showAppToast(String message) {
  appMessenger.currentState
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

/// 안심 케어 긴급 알림(SOS · 낙상 · 위험 수치): 놓치지 않게 대화상자로 띄운다.
void showCriticalAlert(String title, String body, {required VoidCallback onOpen}) {
  final context = appNavigator.currentContext;
  if (context == null) return;
  showDialog<void>(
    context: context,
    builder: (context) => AlertDialog(
      icon: const Icon(Icons.warning_amber_rounded, color: alertRed, size: 40),
      title: Text(title),
      content: Text(body),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('닫기')),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: alertRed, foregroundColor: Colors.white),
          onPressed: () {
            Navigator.pop(context);
            onOpen();
          },
          child: const Text('자세히 보기'),
        ),
      ],
    ),
  );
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
      title: kAppName,
      debugShowCheckedModeBanner: false,
      scaffoldMessengerKey: appMessenger,
      navigatorKey: appNavigator,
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
