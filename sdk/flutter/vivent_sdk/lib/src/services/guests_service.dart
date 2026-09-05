import '../http_client.dart';
import '../models/models.dart';

/// Guest list, RSVP tallies, and the public RSVP flow. There is no guest
/// login — the invite token *is* the credential, so the RSVP calls need no
/// authentication at all.
class GuestsService {
  final ViventHttpClient _http;
  GuestsService(this._http);

  /// `POST /events/:eventId/guests` — requires `manage_guests`. The returned
  /// guest carries an [ViventGuest.inviteToken]; build the WhatsApp/SMS/email
  /// share link from it client-side.
  Future<ViventGuest> add(
    String eventId, {
    required String name,
    String? contact,
    int partySize = 1,
  }) async {
    final res = await _http.post('/events/$eventId/guests', body: {
      'name': name,
      if (contact != null) 'contact': contact,
      'partySize': partySize,
    });
    return ViventGuest.fromJson(res as Map<String, dynamic>);
  }

  /// `GET /events/:eventId/guests` — the roster plus both tallies.
  Future<ViventGuestRoster> roster(String eventId) async {
    final res = await _http.get('/events/$eventId/guests');
    return ViventGuestRoster.fromJson(res as Map<String, dynamic>);
  }

  /// `DELETE /events/:eventId/guests/:guestId`
  Future<void> remove(String eventId, int guestId) =>
      _http.delete('/events/$eventId/guests/$guestId');

  /// `GET /rsvp/:token` — public. What the guest sees when they tap the
  /// invite link, before answering.
  Future<ViventInvite> invite(String inviteToken) async {
    final res = await _http.get('/rsvp/$inviteToken');
    return ViventInvite.fromJson(res as Map<String, dynamic>);
  }

  /// `POST /rsvp/:token` — public. [status] is `yes`, `no`, or `maybe`;
  /// re-answering overwrites the previous response.
  Future<ViventInvite> respond(
    String inviteToken, {
    required String status,
    String? note,
  }) async {
    final res = await _http.post('/rsvp/$inviteToken', body: {
      'status': status,
      if (note != null) 'note': note,
    });
    return ViventInvite.fromJson(res as Map<String, dynamic>);
  }
}
