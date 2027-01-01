-- 用户决策（2026-12-15，方案二）：公开视图自身排除“所属栏目已停用”的文章，
-- 使直接引用视图的查询（如 daily-brief 事件簇）与 snapshot/decision/verify-privacy 的 c.enabled 口径一致。
-- 列集合与顺序不变，CREATE OR REPLACE 可重复执行；sources 表无 enabled 列，无需额外过滤。
CREATE OR REPLACE VIEW v_public_articles AS
SELECT * FROM articles a
WHERE a.publication_status = 'published' AND a.published_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM source_columns c
    WHERE c.source_id = a.source_id AND c.column_id = a.column_id AND c.enabled)
ORDER BY a.published_at DESC, a.id DESC;
