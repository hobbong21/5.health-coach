// 통합 알림(상단 🔔): 닥터 메시지와 안심 케어 위험 알림을 시간순으로 한곳에.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';
import 'care_cards.dart';
import 'guardian_view.dart';

class AlertsView extends StatelessWidget {
  const AlertsView({super.key});

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    final chats = context.read<MessengerController>();
    final version = context.select<MessengerController, int>((chats) => chats.doctorVersion + chats.monitorVersion);
    return Loader<List<Map>>(
      key: ValueKey('alerts$version'),
      load: () async {
        final results = await Future.wait([api.get('/consultant'), api.get('/monitor/alerts')]);
        final doctor = ((results[0] as Map)['messages'] as List).cast<Map>().map((message) => {...message, 'source': 'doctor'});
        final monitor = ((results[1] as Map)['alerts'] as List).cast<Map>().map((alert) => {...alert, 'source': 'monitor'});
        return [...doctor, ...monitor]..sort((a, b) => '${b['createdAt']}'.compareTo('${a['createdAt']}'));
      },
      builder: (context, items, reload) {
        Future<void> open(Map item) async {
          if (item['source'] == 'doctor') {
            if (item['readAt'] == null) await guard(context, () => api.patch('/consultant/messages/${item['id']}/read', {}));
            chats.setView('consultant');
          } else {
            if (item['readAt'] == null) await guard(context, () => api.put('/monitor/alerts/read', {'ids': [item['id']]}));
            await chats.refreshMonitor();
            GuardianView.tab = 'alerts';
            chats.setView('guardian');
          }
        }

        return WorkspaceList(children: [
          if (items.isEmpty)
            EmptyHint('새 알림이 없습니다. 닥터의 추천과 가족 위험 신호가 여기에 모입니다.', icon: Icons.notifications_none, actionLabel: '가족 지키기 알아보기', onAction: () => chats.setView('family')),
          for (final item in items.take(80))
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
              child: ResultCard(
                title: item['source'] == 'doctor' ? '닥터 온 · ${item['title'] ?? '메시지'}' : '${item['title']}',
                icon: item['source'] == 'doctor' ? Icons.medical_services_outlined : Icons.shield_outlined,
                detail: '${dateTimeShort(item['createdAt'])} · ${item['body']}',
                status: item['readAt'] == null ? (item['level'] == 'critical' ? '긴급' : '새 알림') : null,
                level: item['level'] == 'critical' ? 'high' : 'normal',
                action: item['source'] == 'doctor' ? '닥터와 이야기하기' : '가족 상태 확인하기',
                onTap: () => open(item),
              ),
            ),
        ]);
      },
    );
  }
}
