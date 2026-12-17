# Security Specification — Sheikh Yaseen Tower Parking Firestore Rules

## 1. Data Invariants
1. No unauthenticated caller may read or write any document (`/{document=**}` defaults to `false`).
2. Every authenticated session must carry `request.auth.token.email_verified == true`.
3. Only the bootstrapped owner (`essanzaa@gmail.com` with verified email) or a document in `/admins/{uid}` has administrative privileges.
4. Operators in `/operators/{uid}` can only be created or role-modified by an Admin; operators can read only their own profile (`request.auth.uid == operatorUid`).
5. A staff operator can only create or list `parking_entries` matching their assigned `department` (`car` or `motorcycle`, or both when `department == 'both'`), and `operatorUid` must strictly equal `request.auth.uid`.
6. Token counters in `/token_counters/{counterId}` cannot decrement and enforce `vehicleType` matching `car` or `motorcycle`.
7. `createdAt` and `updatedAt` timestamps must equal `request.time`; `createdAt`, `clientEntryId`, `operatorUid`, and `ticketNumber` are immutable on updates.
8. Audit logs are append-only (`update` and `delete` forbidden) with `actorUid == request.auth.uid` and `createdAt == request.time`.

## 2. "Dirty Dozen" Adversarial Payloads
1. Unauthenticated read on `/parking_entries` -> `PERMISSION_DENIED`
2. Unverified email user (`email_verified: false`) attempting `essanzaa@gmail.com` admin spoof -> `PERMISSION_DENIED`
3. Staff user writing a self-promoted `/admins/{uid}` document -> `PERMISSION_DENIED`
4. Staff user modifying their own `/operators/{uid}.department` from `car` to `both` -> `PERMISSION_DENIED`
5. Car-only staff user creating a `motorcycle` document in `/parking_entries` -> `PERMISSION_DENIED`
6. Car-only staff user listing `/parking_entries` without scoping to `car` -> `PERMISSION_DENIED`
7. Client injecting ghost field `extraHack: true` into `/parking_entries` -> `PERMISSION_DENIED`
8. Client injecting oversized `vehicleRegistration` (500 chars) or invalid symbols -> `PERMISSION_DENIED`
9. Client forging `operatorUid` of another user in `/parking_entries` -> `PERMISSION_DENIED`
10. Client spoofing historical `createdAt` timestamp instead of `request.time` -> `PERMISSION_DENIED`
11. Staff user editing `/settings/global` parking rates -> `PERMISSION_DENIED`
12. Staff user deleting or updating an `/audit_logs/{logId}` entry -> `PERMISSION_DENIED`
