import 'package:flutter/material.dart';

import '../../../core/theme.dart';

/// 얼굴 아래 이름이 있는 칸. 누르면 선택되고, 선택된 뒤에는 얼굴이 사진 버튼, 이름이 입력 칸이 된다.
class MemberNode extends StatelessWidget {
  const MemberNode({
    super.key,
    required this.id,
    required this.name,
    required this.label,
    required this.face,
    required this.hasPhoto,
    required this.selected,
    required this.editing,
    required this.semantics,
    required this.onTap,
    required this.onPhoto,
    required this.onEditName,
    required this.onName,
    this.editable = true,
    this.locked = false,
  });

  final String id;

  /// 비어 있으면 [label]로 부른다.
  final String name;

  /// 호칭이나 번호.
  final String label;
  final Widget face;
  final bool hasPhoto;
  final bool selected;
  final bool editable;
  final bool editing;

  /// 본인이나 가입한 가족. 이름과 사진은 그 사람이 직접 정한다.
  final bool locked;
  final String semantics;
  final VoidCallback onTap;
  final VoidCallback onPhoto;
  final VoidCallback onEditName;
  final void Function(String name, bool next) onName;

  @override
  Widget build(BuildContext context) {
    final unnamed = name.isEmpty;
    final title = Text(
      unnamed ? label : name,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: const TextStyle(fontSize: 14, height: 1.3, fontWeight: FontWeight.w600),
    );
    final small = TextStyle(fontSize: 12, height: 1.3, color: context.gp.secondaryText);

    if (!selected || !editable) {
      return Semantics(
        button: true,
        selected: selected,
        label: semantics,
        excludeSemantics: true,
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: onTap,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              face,
              const SizedBox(height: 3),
              title,
              unnamed
                  ? const SizedBox(height: 16)
                  : Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
            ],
          ),
        ),
      );
    }
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        if (locked)
          face
        else
          Semantics(
          button: true,
          label: !hasPhoto ? '$label 사진 넣기' : '$label 사진 바꾸기',
          excludeSemantics: true,
          child: InkWell(borderRadius: BorderRadius.circular(16), onTap: onPhoto, child: face),
        ),
        const SizedBox(height: 3),
        if (locked) ...[
          title,
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
        ] else if (editing) ...[
          _NameField(key: ValueKey(id), initial: name, onDone: onName),
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
        ] else
          Semantics(
            button: true,
            label: unnamed ? '$label 이름 입력' : '$name, $label, 이름 바꾸기',
            excludeSemantics: true,
            child: InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: onEditName,
              child: SizedBox(
                width: double.infinity,
                child: Column(
                  children: [
                    title,
                    if (unnamed)
                      Text(
                        '이름 입력',
                        style: small.copyWith(
                          color: context.cs.primary,
                          fontWeight: FontWeight.w600,
                          decoration: TextDecoration.underline,
                        ),
                      )
                    else
                      Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// 노드 안에서 바로 쓰는 이름 칸. 완료하거나 바깥을 누르면 저장한다.
class _NameField extends StatefulWidget {
  const _NameField({super.key, required this.initial, required this.onDone});
  final String initial;
  final void Function(String name, bool next) onDone;

  @override
  State<_NameField> createState() => _NameFieldState();
}

class _NameFieldState extends State<_NameField> {
  late final _text = TextEditingController(text: widget.initial);
  var _done = false;

  void _finish(bool next) {
    if (_done) return;
    _done = true;
    widget.onDone(_text.text, next);
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
    width: 84,
    height: 28,
    child: TextField(
      controller: _text,
      autofocus: true,
      maxLength: 32,
      textAlign: TextAlign.center,
      textAlignVertical: TextAlignVertical.center,
      textInputAction: TextInputAction.next,
      style: const TextStyle(fontSize: 14, height: 1.2, fontWeight: FontWeight.w600),
      decoration: InputDecoration(
        hintText: '이름',
        counterText: '',
        isDense: true,
        filled: true,
        fillColor: context.cs.surface,
        contentPadding: const EdgeInsets.symmetric(horizontal: 4, vertical: 5),
        border: const OutlineInputBorder(borderRadius: BorderRadius.all(Radius.circular(8))),
        enabledBorder: const OutlineInputBorder(borderRadius: BorderRadius.all(Radius.circular(8))),
        focusedBorder: OutlineInputBorder(
          borderRadius: const BorderRadius.all(Radius.circular(8)),
          borderSide: BorderSide(color: context.cs.primary, width: 2),
        ),
      ),
      onEditingComplete: () {},
      onSubmitted: (_) => _finish(true),
      onTapOutside: (_) => _finish(false),
    ),
  );
}

class RoundIcon extends StatelessWidget {
  const RoundIcon(this.icon, this.color, this.size, {super.key});
  final IconData icon;
  final Color color;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      color: color,
      shape: BoxShape.circle,
      border: Border.all(color: Colors.white, width: 2),
    ),
    child: Icon(icon, size: size - 9, color: Colors.white),
  );
}

class StatusBadge extends StatelessWidget {
  const StatusBadge(this.text, this.color, {super.key});
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
    decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(8)),
    child: Text(
      text,
      style: const TextStyle(fontSize: 12, height: 1.3, fontWeight: FontWeight.w600, color: Colors.white),
    ),
  );
}
