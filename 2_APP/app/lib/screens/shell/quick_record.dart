// 하단 메뉴 가운데 ＋ 기록: 가장 자주 하는 기록을 한 번에 시작한다.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/theme.dart';
import '../views/activity_tab.dart';
import '../views/care_cards.dart';
import '../views/care_views.dart';
import '../views/services_view.dart';
import 'messenger_controller.dart';

Future<void> showQuickRecord(BuildContext context) async {
  final chats = context.read<MessengerController>();
  final choice = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (context) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('무엇을 기록할까요?', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 12),
          GridView.count(
            crossAxisCount: 3,
            shrinkWrap: true,
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.05,
            physics: const NeverScrollableScrollPhysics(),
            children: [
              for (final (key, label, icon) in const [
                ('bp', '혈압', Icons.favorite_border),
                ('glucose', '혈당', Icons.bloodtype_outlined),
                ('meds', '복약 체크', Icons.medication_outlined),
                ('journal', '오늘 일지', Icons.edit_note),
                ('activity', '걸음 · 수면', Icons.directions_walk),
                ('visits', '진료 · 검사', Icons.local_hospital_outlined),
              ])
                Material(
                  color: context.cs.primary.withValues(alpha: .08),
                  borderRadius: BorderRadius.circular(16),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(16),
                    onTap: () => Navigator.pop(context, key),
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(icon, color: context.cs.primary, size: 28),
                      const SizedBox(height: 8),
                      Text(label, style: const TextStyle(fontWeight: FontWeight.w600)),
                    ]),
                  ),
                ),
            ],
          ),
        ]),
      ),
    ),
  );
  if (choice == null || !context.mounted) return;
  switch (choice) {
    case 'bp' || 'glucose':
      await showVitalEntry(context, initial: choice);
    case 'journal':
      await openEntryPage(context, '오늘 일지', const JournalTab(entry: true));
    case 'activity':
      await openEntryPage(context, '활동 · 수면 입력', const ActivityTab(entry: true));
    default:
      HealthcareView.tab = choice;
      chats.setView('healthcare');
      return;
  }
  // 기록 뒤 홈 · 헬스케어 숫자를 새로 그린다.
  chats.refreshDoctor();
}
