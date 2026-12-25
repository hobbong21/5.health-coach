// 하단 메뉴 '가족': 가족 지키기(안심 케어)와 관계 네트워크를 한 탭에.
import 'package:flutter/material.dart';

import '../../core/theme.dart';
import '../../widgets/common.dart';
import 'guardian_view.dart';
import 'relations_view.dart';

class FamilyView extends StatefulWidget {
  const FamilyView({super.key});

  /// 다른 화면이 열 구역을 정해 두는 값(guardian · relations).
  static String section = 'guardian';

  @override
  State<FamilyView> createState() => _FamilyViewState();
}

class _FamilyViewState extends State<FamilyView> {
  late String section;

  @override
  void initState() {
    super.initState();
    // late 초기값으로 두면 지운 뒤에 읽혀 늘 '가족 지키기'가 열린다. 먼저 읽고 지운다.
    section = FamilyView.section;
    FamilyView.section = 'guardian';
  }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      ContentWidth(
        maxWidth: 880,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 2),
          child: SizedBox(
            width: double.infinity,
            child: SegmentedButton<String>(
              showSelectedIcon: false,
              style: SegmentedButton.styleFrom(selectedBackgroundColor: context.gp.fill, selectedForegroundColor: Colors.white),
              segments: const [
                ButtonSegment(value: 'guardian', icon: Icon(Icons.shield_outlined, size: 18), label: Text('가족 지키기')),
                ButtonSegment(value: 'relations', icon: Icon(Icons.hub_outlined, size: 18), label: Text('관계 네트워크')),
              ],
              selected: {section},
              onSelectionChanged: (value) => setState(() => section = value.first),
            ),
          ),
        ),
      ),
      Expanded(child: section == 'relations' ? const RelationsView() : const GuardianView()),
    ]);
  }
}
