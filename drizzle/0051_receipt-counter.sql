ALTER TABLE "conferences" ADD COLUMN "next_receipt_no" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Start each conference's counter after the highest receipt number it ever gave out: the ones in
-- use, and the ones recorded in its Activity Logs (participant created / updated / deleted, and
-- receipts sent), since a deleted record may have had its receipt emailed.
-- GREATEST and the last condition keep it safe to run twice: the counter never goes back, and a
-- second run writes nothing.
UPDATE "conferences" c SET "next_receipt_no" = GREATEST(c."next_receipt_no", n."last" + 1)
FROM (
  SELECT "conference_id", max("no")::integer AS "last"
  FROM (
    SELECT "conference_id"::text AS "conference_id", "receipt_no"::numeric AS "no"
    FROM "conference_participants" WHERE "receipt_no" IS NOT NULL
    UNION ALL
    SELECT a."data"->>'conferenceId', (a."data"->>'receiptNo')::numeric
    FROM "audit_log" a
    WHERE a."entity_type" = 'conference_participant'
      AND a."action" IN ('participant.created', 'participant.updated', 'participant.deleted')
      AND jsonb_typeof(a."data"->'receiptNo') = 'number'
    UNION ALL
    SELECT a."data"->>'conferenceId', (a."data"->'before'->>'receiptNo')::numeric
    FROM "audit_log" a
    WHERE a."entity_type" = 'conference_participant'
      AND a."action" = 'participant.updated'
      AND jsonb_typeof(a."data"->'before'->'receiptNo') = 'number'
    UNION ALL
    SELECT a."entity_id", (e.value #>> '{}')::numeric
    FROM "audit_log" a
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(a."data"->'receiptNos') = 'array' THEN a."data"->'receiptNos' ELSE '[]'::jsonb END
    ) e
    WHERE a."entity_type" = 'conference'
      AND a."action" = 'participant.receipts_sent'
      AND jsonb_typeof(e.value) = 'number'
  ) "numbers"
  GROUP BY "conference_id"
) n
WHERE c."id"::text = n."conference_id" AND c."next_receipt_no" < n."last" + 1;
