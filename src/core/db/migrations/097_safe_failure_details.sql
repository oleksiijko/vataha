-- Earlier releases copied arbitrary engine errors into attention. Keep legacy failures
-- visible without carrying credentials into cards, the Inbox or desktop notifications.
UPDATE tasks SET attention = json_set(attention, '$.detail',
  'The earlier turn failed. Open the task for details, then retry.')
WHERE json_extract(attention, '$.kind') = 'failed';
