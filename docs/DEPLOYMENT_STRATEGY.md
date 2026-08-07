# Deployment Strategy

## Infrastructure Approach
- Use a dedicated Hetzner server for media ingest and edge services.
- Deploy the media stack using containerized infrastructure for portability and maintainability.
- Use Bunny CDN as the delivery layer for optimized playback distribution.

## Security Controls
- Enforce TLS for all public endpoints.
- Use JWT-based stream authorization.
- Restrict network access using firewall rules.
- Implement CDN token rules to reduce unauthorized access.

## Release Model
1. Deploy to staging or isolated pilot environment.
2. Validate ingest, playback, auth, and admin flows.
3. Run load tests under simulated peak traffic.
4. Roll out to production gradually.
5. Decommission legacy services after cutover.

## Operational Readiness
- Monitor CPU, memory, bandwidth, stream health, and drop-off events.
- Define rollback procedures before production cutover.
- Maintain runbooks for incident response and stream termination.
