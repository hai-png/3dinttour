# Firebase Security Rules

This directory contains the Firebase Security Rules for the 3D Interactive Tour application.

## Rules File

**`firebase-rules.json`** - This is the **authoritative** rules file for the Firebase Realtime Database.

### Structure

The rules enforce:
- **Read access**: Public for `/availability` and `/brands/$brandId/availability` (anyone can view unit availability)
- **Write access**: Role-gated — only authenticated users whose `/users/<uid>/role` is `admin` or `agent` may modify availability (agents scoped to their assigned `brand` under `/brands/$brandId/availability`, and cannot delete unit records)
- **Status validation**: Validated via RTDB string expressions (`newData.val() === 'available' || ...`) covering `available`, `reserved`, `sold`, `unavailable`
- **Field-level validation**: Strict type, length, and key checks (`$other: false`)
- **User data**: Users can read their own profile (`auth != null && $uid === auth.uid`), admins can read all profiles; **self-promotion of `role` is blocked** (only admins or Firebase Admin SDK can assign/change roles)
- **Settings**: Only admins can read/modify settings
- **Logs**: Append-only (`!data.exists()`) with `userId === auth.uid`; readable only by admins
- **Default deny**: Unmatched root paths deny read and write (`"$other": { ".read": false, ".write": false }`)

### Deployment

To deploy these rules to Firebase:

```bash
firebase deploy --only database:rules
```

Or using the Firebase CLI:

```bash
firebase deploy --database-rules firebase-rules.json
```

## Security Notes

1. **API keys are not secrets**: Firebase API keys are included in client-side code by design. Security is enforced through these rules, not through key secrecy.

2. **Authentication required for writes**: Only authenticated users can modify availability data.

3. **Validation**: All status updates are validated to prevent invalid data.

4. **Future improvements**:
   - Implement Firebase App Check for additional security
   - Add rate limiting to prevent abuse
   - Consider implementing Cloud Functions for complex business logic
