-- Throwaway chat-media E2E fixtures (run #275 probe) — DETERMINISTIC RESET,
-- following docs/plans/e2e-waitlist-join/seed-e2e-waitlist.sql conventions:
-- e2e- ids, capacity DERIVED (7v7 => 14, min_players = 12 per the invariant),
-- roster row for the seed player. Applied by scripts/kl-e2e-chat-media-probe.mjs
-- (seed phase), cleaned by the same script (cleanup phase).
INSERT INTO venues (id, owner_id, name, city, location, is_approved)
VALUES ('e2e-chatmedia-venue', 'e2e-chatmedia-owner', 'ChatMedia E2E Venue', 'Riyadh',
        ST_GeographyFromText('POINT(46.6753 24.7136)'), true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO pitches (id, venue_id, name, size, surface_type, environment, hourly_rate)
VALUES ('e2e-chatmedia-pitch', 'e2e-chatmedia-venue', 'ChatMedia E2E Pitch 7v7',
        '7v7', 'Grass', 'Indoor', 0.00)
ON CONFLICT (id) DO UPDATE SET size = EXCLUDED.size;

INSERT INTO matches (id, host_id, pitch_id, title, match_type, gender_rule,
                     status, scheduled_at, duration_mins, price_per_player,
                     pitch_cost_sar, max_players, min_players, location, booking_mode)
SELECT 'e2e-chatmedia-match', 'e2e-chatmedia-owner', 'e2e-chatmedia-pitch',
       'ChatMedia E2E Match', 'Casual', 'Mixed',
       'Open', now() + interval '26 hours', 90, 0.00, 0.00,
       14, 12,
       ST_GeographyFromText('POINT(46.6753 24.7136)'), 'koralink'
FROM pitches p WHERE p.id = 'e2e-chatmedia-pitch'
ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, scheduled_at = EXCLUDED.scheduled_at;

INSERT INTO match_players (match_id, user_id, team, is_host)
VALUES ('e2e-chatmedia-match', (SELECT id FROM users WHERE phone = '+966500000001'), 'Home', false)
ON CONFLICT (match_id, user_id) DO NOTHING;
