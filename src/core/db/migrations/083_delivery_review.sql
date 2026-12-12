-- Only journal-owned questions are delivery decisions; ordinary agent questions stay editable.
UPDATE items SET data = json_set(data, '$.purpose', 'delivery_review')
WHERE id IN (SELECT question_id FROM session_prompts WHERE question_id IS NOT NULL);
