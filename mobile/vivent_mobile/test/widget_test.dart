import 'package:flutter_test/flutter_test.dart';
import 'package:vivent_mobile/main.dart';

void main() {
  testWidgets('shows the replicated Vivent dashboard', (tester) async {
    await tester.pumpWidget(const ViventApp());
    expect(find.text('Celebrate together'), findsOneWidget);
    expect(find.text('Create celebration'), findsOneWidget);
    expect(find.text('Celebrations'), findsOneWidget);
  });
}
