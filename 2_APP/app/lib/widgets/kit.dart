import 'dart:async';

import 'package:flutter/material.dart';

import '../core/theme.dart';
import 'common.dart';

/// 웹 workspace-view의 머리글: ← 버튼 · (분류 글자) · 제목 · 설명 · 오른쪽 표시.
/// [compact]: 휴대폰 앱 상단바(제목 한 줄, 설명·분류 글자 숨김). [onBack]이 없으면 화살표를 그리지 않는다.
class WorkspaceHeader extends StatelessWidget {
  const WorkspaceHeader({super.key, required this.title, required this.subtitle, this.kicker, this.trailing, this.onBack, this.compact = false, this.leading});
  final String title;
  final String subtitle;
  final String? kicker;
  final Widget? trailing;
  final VoidCallback? onBack;
  final bool compact;

  /// 화살표 대신 왼쪽에 둘 단추(휴대폰 상단바의 ☰ 메뉴).
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    final back = onBack == null ? leading : IconButton(onPressed: onBack, tooltip: '뒤로', icon: const Icon(Icons.arrow_back));
    if (compact) {
      return Material(
        color: context.cs.surface,
        child: SafeArea(
          bottom: false,
          child: Container(
            height: 56,
            decoration: BoxDecoration(border: Border(bottom: BorderSide(color: context.gp.border))),
            padding: EdgeInsets.fromLTRB(back == null ? 20 : 4, 0, 16, 0),
            child: Row(children: [
              ?back,
              Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w700))),
              ?trailing,
            ]),
          ),
        ),
      );
    }
    return Material(
      color: context.cs.surface,
      child: SafeArea(
        bottom: false,
        child: Container(
          decoration: BoxDecoration(border: Border(bottom: BorderSide(color: context.gp.border))),
          padding: EdgeInsets.fromLTRB(back == null ? 20 : 8, 10, 16, 12),
          child: Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
            if (back != null) ...[back, const SizedBox(width: 4)],
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                if (kicker != null)
                  Text(kicker!, style: TextStyle(fontSize: 11, letterSpacing: .8, fontWeight: FontWeight.w600, color: context.cs.primary)),
                Text(title, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
                Text(subtitle, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
              ]),
            ),
            ?trailing,
          ]),
        ),
      ),
    );
  }
}

bool _narrow(BuildContext context) => MediaQuery.sizeOf(context).width <= 760;

/// 웹 count-chip.
class CountChip extends StatelessWidget {
  const CountChip(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
        decoration: BoxDecoration(color: context.gp.secondaryBg, borderRadius: BorderRadius.circular(12)),
        child: Text(text, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: context.gp.secondaryText)),
      );
}

/// 웹 inbox-tab 모양의 분류 단추 줄(대화 목록 · 소식 · 관계 · 헬스케어 탭 공용).
class PillTabs extends StatelessWidget {
  const PillTabs({super.key, required this.items, required this.selected, required this.onSelect, this.badges = const {}, this.padding});
  final List<(String, String)> items;
  final String selected;
  final ValueChanged<String> onSelect;
  final Map<String, int> badges;
  final EdgeInsets? padding;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: padding ?? EdgeInsets.fromLTRB(_narrow(context) ? 12 : 16, 12, _narrow(context) ? 12 : 16, 0),
      child: Row(children: [
        for (final (key, label) in items)
          Padding(
            padding: const EdgeInsets.only(right: 6),
            child: ChoiceChip(
              showCheckmark: false,
              selected: key == selected,
              onSelected: (_) => onSelect(key),
              label: Row(mainAxisSize: MainAxisSize.min, children: [
                Text(label),
                if ((badges[key] ?? 0) > 0) ...[
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    decoration: BoxDecoration(color: context.cs.primary, borderRadius: BorderRadius.circular(10)),
                    child: Text('${badges[key]}', style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600)),
                  ),
                ],
              ]),
            ),
          ),
      ]),
    );
  }
}

/// 두 번 눌러 확인(웹의 data-armed 버튼): 처음 누르면 [armedLabel]로 바뀌고 몇 초 뒤 되돌아간다.
class ArmedButton extends StatefulWidget {
  const ArmedButton({super.key, required this.label, required this.armedLabel, required this.onConfirmed, this.outlined = false, this.seconds = 4});
  final String label;
  final String armedLabel;
  final Future<void> Function() onConfirmed;
  final bool outlined;
  final int seconds;

  @override
  State<ArmedButton> createState() => _ArmedButtonState();
}

class _ArmedButtonState extends State<ArmedButton> {
  bool armed = false;
  bool busy = false;
  Timer? timer;

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> press() async {
    if (!armed) {
      setState(() => armed = true);
      timer = Timer(Duration(seconds: widget.seconds), () {
        if (mounted) setState(() => armed = false);
      });
      return;
    }
    timer?.cancel();
    setState(() => busy = true);
    await widget.onConfirmed();
    if (mounted) setState(() => busy = armed = false);
  }

  @override
  Widget build(BuildContext context) {
    final danger = context.gp.danger;
    final child = Text(armed ? widget.armedLabel : widget.label);
    return widget.outlined
        ? OutlinedButton(
            style: OutlinedButton.styleFrom(foregroundColor: danger, side: BorderSide(color: danger), minimumSize: const Size.fromHeight(46)),
            onPressed: busy ? null : press,
            child: child,
          )
        : TextButton(style: TextButton.styleFrom(foregroundColor: danger), onPressed: busy ? null : press, child: child);
  }
}

/// 웹 device-facts(dt/dd 짝) 한 줄.
class FactRow extends StatelessWidget {
  const FactRow(this.label, this.value, {super.key});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 130, child: Text(label, style: TextStyle(color: context.gp.secondaryText))),
          Expanded(child: Text(value, style: const TextStyle(fontWeight: FontWeight.w500))),
        ]),
      );
}

/// 웹 field-label + settings-input.
class LabeledField extends StatelessWidget {
  const LabeledField({
    super.key,
    required this.label,
    required this.controller,
    this.hint,
    this.maxLength,
    this.maxLines = 1,
    this.keyboardType,
    this.obscure = false,
    this.onChanged,
  });
  final String label;
  final TextEditingController controller;
  final String? hint;
  final int? maxLength;
  final int maxLines;
  final TextInputType? keyboardType;
  final bool obscure;
  final ValueChanged<String>? onChanged;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(label, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: context.gp.secondaryText)),
          const SizedBox(height: 6),
          TextField(
            controller: controller,
            maxLength: maxLength,
            maxLines: obscure ? 1 : maxLines,
            minLines: maxLines > 1 ? 3 : 1,
            keyboardType: keyboardType,
            obscureText: obscure,
            onChanged: onChanged,
            decoration: InputDecoration(hintText: hint, counterText: '', isDense: true),
          ),
        ]),
      );
}

/// 웹 form-footer: 왼쪽 안내 글 + 오른쪽 단추들.
class FormFooter extends StatelessWidget {
  const FormFooter({super.key, this.note, required this.actions});
  final String? note;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          runSpacing: 8,
          spacing: 8,
          children: [
            if (note != null)
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Text(note!, style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText, height: 1.45)),
              ),
            Wrap(spacing: 6, runSpacing: 6, children: actions),
          ],
        ),
      );
}

/// 웹 save-button(작은 채운 단추).
class SaveButton extends StatelessWidget {
  const SaveButton(this.label, {super.key, required this.onPressed});
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => FilledButton(
        style: FilledButton.styleFrom(minimumSize: const Size(72, 40), padding: const EdgeInsets.symmetric(horizontal: 16)),
        onPressed: onPressed,
        child: Text(label),
      );
}

/// 웹 quiet-button.
class QuietButton extends StatelessWidget {
  const QuietButton(this.label, {super.key, required this.onPressed, this.danger = false, this.icon});
  final String label;
  final VoidCallback? onPressed;
  final bool danger;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final style = TextButton.styleFrom(
      foregroundColor: danger ? context.gp.danger : null,
      minimumSize: const Size(40, 36),
      padding: const EdgeInsets.symmetric(horizontal: 10),
    );
    return icon == null
        ? TextButton(style: style, onPressed: onPressed, child: Text(label))
        : TextButton.icon(style: style, onPressed: onPressed, icon: Icon(icon, size: 18), label: Text(label));
  }
}

/// 웹 contact-card: 아바타(또는 머리 글자 상자) · 이름 · 설명 · 오른쪽 단추들.
class ContactRow extends StatelessWidget {
  const ContactRow({super.key, required this.name, this.subtitle, this.avatar, this.leading, this.actions = const [], this.onTap, this.selected = false});
  final String name;
  final String? subtitle;
  final String? avatar;
  final Widget? leading;
  final List<Widget> actions;
  final VoidCallback? onTap;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: selected ? context.cs.primary.withValues(alpha: .08) : Colors.transparent,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(children: [
            leading ?? Avatar(name: name, url: avatar, size: 38),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(name, style: const TextStyle(fontWeight: FontWeight.w600)),
                if (subtitle != null && subtitle!.isNotEmpty)
                  Text(subtitle!, style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
              ]),
            ),
            if (actions.isNotEmpty) Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 2, children: actions),
          ]),
        ),
      ),
    );
  }
}

/// 머리 글자 상자(그룹·증명서 종류 아이콘 자리).
class LetterBox extends StatelessWidget {
  const LetterBox(this.text, {super.key, this.color});
  final String text;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final tint = color ?? context.cs.primary;
    return Container(
      width: 38,
      height: 38,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: tint.withValues(alpha: .14), shape: BoxShape.circle),
      child: Text(text, style: TextStyle(color: tint, fontWeight: FontWeight.w600)),
    );
  }
}

/// 섹션 안 소제목.
class SubHeading extends StatelessWidget {
  const SubHeading(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(0, 12, 0, 6),
        child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600)),
      );
}

/// 웹 select(라벨 + 드롭다운).
class LabeledSelect<T> extends StatelessWidget {
  const LabeledSelect({super.key, required this.label, required this.value, required this.items, required this.onChanged});
  final String label;
  final T value;
  final List<(T, String)> items;
  final ValueChanged<T> onChanged;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (label.isNotEmpty) ...[
            Text(label, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: context.gp.secondaryText)),
            const SizedBox(height: 6),
          ],
          DropdownButtonFormField<T>(
            initialValue: value,
            isExpanded: true,
            decoration: const InputDecoration(isDense: true),
            items: [for (final (key, text) in items) DropdownMenuItem(value: key, child: Text(text))],
            onChanged: (value) {
              if (value != null) onChanged(value);
            },
          ),
        ]),
      );
}

/// 메뉴 화면 본문: 가운데 정렬 폭 + 아래 여백.
class WorkspaceList extends StatelessWidget {
  const WorkspaceList({super.key, required this.children, this.controller});
  final List<Widget> children;
  final ScrollController? controller;

  @override
  Widget build(BuildContext context) => ListView(
        controller: controller,
        padding: const EdgeInsets.only(bottom: 32),
        children: [ContentWidth(maxWidth: 880, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children))],
      );
}
