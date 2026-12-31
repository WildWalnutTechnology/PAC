WITH activity AS (
    SELECT distinct_id AS sample_id, event AS name,
        coalesce(toString(properties.section), toString(properties.page), '') AS area,
        coalesce(toString(properties.app_kind), '') AS app,
        coalesce(toString(properties.result), '') AS outcome
    FROM events
    WHERE timestamp >= now() - INTERVAL 30 DAY AND timestamp < now()
        AND properties.surface = 'desktop' AND toString(properties.usage_version) = '2'
        AND startsWith(event, 'pac_')
        AND event NOT IN ('pac_connection_started', 'pac_connection_succeeded', 'pac_connection_failed', 'pac_connection_lost')
), population AS (
    SELECT uniqExact(sample_id) AS active_ids FROM activity
)
SELECT name, area, app,
    CASE
        WHEN outcome != '' THEN outcome
        WHEN name IN ('pac_page_viewed', 'pac_section_viewed') THEN 'view'
        WHEN endsWith(name, '_requested') THEN 'request'
        WHEN endsWith(name, '_started') THEN 'start'
        ELSE 'action'
    END AS phase,
    uniqExact(sample_id) AS used_ids,
    max(active_ids) AS total_ids,
    round(100.0 * uniqExact(sample_id) / nullIf(max(active_ids), 0), 2) AS usage_pct,
    count() AS occurrences
FROM activity CROSS JOIN population
WHERE name != 'pac_workspace_opened'
GROUP BY name, area, app, phase
ORDER BY used_ids DESC, name, area, app, phase
LIMIT 1000
