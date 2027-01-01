-- Existing decisions retain their provenance. Current service notices are reclassified on read.
ALTER TABLE article_ai_decisions
  DROP CONSTRAINT article_ai_decisions_doc_type_check,
  ADD CONSTRAINT article_ai_decisions_doc_type_check CHECK
    (doc_type IN ('政策法规','标准规范','项目与试点','监管与许可','行业动态','公共服务'));
