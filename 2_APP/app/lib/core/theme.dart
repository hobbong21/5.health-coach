import 'package:flutter/material.dart';

/// 기존 웹(frontend/src/css/app.css)의 색 토큰을 그대로 옮긴 것.
class GpassColors extends ThemeExtension<GpassColors> {
  const GpassColors({
    required this.secondaryBg,
    required this.secondaryText,
    required this.border,
    required this.bubbleIn,
    required this.bubbleOut,
    required this.bubbleOutText,
    required this.metaIn,
    required this.metaOut,
    required this.badge,
    required this.danger,
    required this.good,
    required this.caution,
    required this.low,
    required this.fill,
    required this.wallpaper,
  });

  final Color secondaryBg;
  final Color secondaryText;
  final Color border;
  final Color bubbleIn;
  final Color bubbleOut;
  final Color bubbleOutText;
  final Color metaIn;
  final Color metaOut;
  final Color badge;
  final Color danger;

  /// 상태 글자색(정상 · 주의 · 낮음). 바탕 · 옅은 칩 위에서 명도 대비 4.5:1 이상.
  final Color good;
  final Color caution;
  final Color low;

  /// 흰 글자를 올리는 채움색(버튼 · 배지 · 고른 칸). 흰 글자와 4.5:1 이상.
  final Color fill;
  final List<Color> wallpaper;

  @override
  GpassColors copyWith() => this;

  @override
  GpassColors lerp(ThemeExtension<GpassColors>? other, double t) => t < .5 ? this : (other as GpassColors? ?? this);
}

const accents = <String, (String, Color)>{
  'blue': ('파랑', Color(0xFF1B69BC)),
  'coral': ('코랄', Color(0xFFB93C29)),
  'olive': ('올리브', Color(0xFF50731F)),
};

/// 긴급 알림의 채움색(대화상자 버튼 · 홈 빨간 띠 · 위험 배지). 흰 글자와 5.6:1.
const alertRed = Color(0xFFC62828);

extension GpassThemeX on BuildContext {
  GpassColors get gp => Theme.of(this).extension<GpassColors>()!;
  ColorScheme get cs => Theme.of(this).colorScheme;
}

ThemeData buildTheme({required bool dark, required String accent}) {
  final primary = dark ? const Color(0xFF7DB6F2) : (accents[accent]?.$2 ?? const Color(0xFF1B69BC));
  final fill = dark ? const Color(0xFF1B69BC) : primary;
  final surface = dark ? const Color(0xFF212121) : Colors.white;
  final background = dark ? const Color(0xFF181818) : Colors.white;
  final text = dark ? Colors.white : Colors.black;
  final colors = dark
      ? GpassColors(
          secondaryBg: const Color(0xFF2C2C2C),
          secondaryText: const Color(0xFFAAAAAA),
          border: const Color(0xFF303030),
          bubbleIn: const Color(0xFF212121),
          bubbleOut: fill,
          bubbleOutText: Colors.white,
          metaIn: const Color(0xFF8D8D8D),
          metaOut: Colors.white.withValues(alpha: .65),
          badge: fill,
          danger: const Color(0xFFFF7A75),
          good: const Color(0xFF3DBE8F),
          caution: const Color(0xFFE89A2E),
          low: const Color(0xFF7DA2F2),
          fill: fill,
          wallpaper: const [Color(0xFF2B3324), Color(0xFF1D2A22), Color(0xFF22302A), Color(0xFF141914)],
        )
      : GpassColors(
          secondaryBg: const Color(0xFFF4F4F5),
          secondaryText: const Color(0xFF676C70),
          border: const Color(0xFFDFE1E5),
          bubbleIn: Colors.white,
          bubbleOut: const Color(0xFFEEFFDE),
          bubbleOutText: Colors.black,
          metaIn: const Color(0xFF676C70),
          metaOut: const Color(0xFF2A7430),
          badge: const Color(0xFF2A7430),
          danger: const Color(0xFFC62828),
          good: const Color(0xFF17734F),
          caution: const Color(0xFF935600),
          low: const Color(0xFF2F62CC),
          fill: fill,
          wallpaper: const [Color(0xFFD5D88D), Color(0xFF88B884), Color(0xFF6BA587), Color(0xFFB5C79A)],
        );

  final scheme = ColorScheme.fromSeed(
    seedColor: primary,
    brightness: dark ? Brightness.dark : Brightness.light,
  ).copyWith(primary: primary, onPrimary: dark ? const Color(0xFF0E1B2A) : Colors.white, surface: surface, onSurface: text, error: colors.danger);

  final base = ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    fontFamily: 'NotoSansKR',
    scaffoldBackgroundColor: background,
    extensions: [colors],
  );
  return base.copyWith(
    appBarTheme: AppBarTheme(
      backgroundColor: surface,
      foregroundColor: text,
      elevation: 0,
      scrolledUnderElevation: .5,
      centerTitle: false,
      titleTextStyle: TextStyle(fontFamily: 'NotoSansKR', fontSize: 18, fontWeight: FontWeight.w600, color: text),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: surface,
      indicatorColor: primary.withValues(alpha: .14),
      elevation: 0,
      height: 64,
      labelTextStyle: WidgetStateProperty.resolveWith(
        (states) => TextStyle(
          fontFamily: 'NotoSansKR',
          fontSize: 12,
          fontWeight: states.contains(WidgetState.selected) ? FontWeight.w600 : FontWeight.w500,
          color: states.contains(WidgetState.selected) ? primary : colors.secondaryText,
        ),
      ),
      iconTheme: WidgetStateProperty.resolveWith(
        (states) => IconThemeData(color: states.contains(WidgetState.selected) ? primary : colors.secondaryText),
      ),
    ),
    dividerTheme: DividerThemeData(color: colors.border, thickness: 1, space: 1),
    inputDecorationTheme: InputDecorationTheme(
      filled: false,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: colors.border)),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: colors.border)),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: primary, width: 2)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size.fromHeight(50),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        textStyle: const TextStyle(fontFamily: 'NotoSansKR', fontSize: 16, fontWeight: FontWeight.w500),
      ),
    ),
    cardTheme: CardThemeData(
      color: surface,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: colors.border)),
    ),
    badgeTheme: const BadgeThemeData(textColor: Colors.white),
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
  );
}
