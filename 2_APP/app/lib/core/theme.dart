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
  final List<Color> wallpaper;

  @override
  GpassColors copyWith() => this;

  @override
  GpassColors lerp(ThemeExtension<GpassColors>? other, double t) => t < .5 ? this : (other as GpassColors? ?? this);
}

const accents = <String, (String, Color)>{
  'blue': ('파랑', Color(0xFF3390EC)),
  'coral': ('코랄', Color(0xFFE5604B)),
  'olive': ('올리브', Color(0xFF6F9A37)),
};

extension GpassThemeX on BuildContext {
  GpassColors get gp => Theme.of(this).extension<GpassColors>()!;
  ColorScheme get cs => Theme.of(this).colorScheme;
}

ThemeData buildTheme({required bool dark, required String accent}) {
  final primary = dark ? const Color(0xFF8774E1) : (accents[accent]?.$2 ?? const Color(0xFF3390EC));
  final surface = dark ? const Color(0xFF212121) : Colors.white;
  final background = dark ? const Color(0xFF181818) : Colors.white;
  final text = dark ? Colors.white : Colors.black;
  final colors = dark
      ? GpassColors(
          secondaryBg: const Color(0xFF2C2C2C),
          secondaryText: const Color(0xFFAAAAAA),
          border: const Color(0xFF303030),
          bubbleIn: const Color(0xFF212121),
          bubbleOut: primary,
          bubbleOutText: Colors.white,
          metaIn: const Color(0xFF8D8D8D),
          metaOut: Colors.white.withValues(alpha: .65),
          badge: primary,
          danger: const Color(0xFFE53935),
          wallpaper: const [Color(0xFF2B3324), Color(0xFF1D2A22), Color(0xFF22302A), Color(0xFF141914)],
        )
      : const GpassColors(
          secondaryBg: Color(0xFFF4F4F5),
          secondaryText: Color(0xFF707579),
          border: Color(0xFFDFE1E5),
          bubbleIn: Colors.white,
          bubbleOut: Color(0xFFEEFFDE),
          bubbleOutText: Colors.black,
          metaIn: Color(0xFFA2ACB4),
          metaOut: Color(0xFF4FAE4E),
          badge: Color(0xFF4FAE4E),
          danger: Color(0xFFE53935),
          wallpaper: [Color(0xFFD5D88D), Color(0xFF88B884), Color(0xFF6BA587), Color(0xFFB5C79A)],
        );

  final scheme = ColorScheme.fromSeed(
    seedColor: primary,
    brightness: dark ? Brightness.dark : Brightness.light,
  ).copyWith(primary: primary, onPrimary: Colors.white, surface: surface, onSurface: text, error: colors.danger);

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
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: colors.border)),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: colors.border)),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: primary, width: 2)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size.fromHeight(50),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        textStyle: const TextStyle(fontFamily: 'NotoSansKR', fontSize: 16, fontWeight: FontWeight.w500),
      ),
    ),
    cardTheme: CardThemeData(
      color: surface,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: colors.border)),
    ),
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
  );
}
