-- © Infinitum Corporation®. All rights reserved.
-- Row-level security for every table that 0001 left open. With RLS enabled and no permissive
-- policy, only the service role (which bypasses RLS) can touch policy, credential, opt-in and
-- deletion data. Links are readable only inside the session's tenant.

ALTER TABLE policy_records       ENABLE ROW LEVEL SECURITY;
ALTER TABLE opt_ins              ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_credentials  ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_log         ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_links       ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ontology_links_read ON ontology_links;
CREATE POLICY ontology_links_read ON ontology_links FOR SELECT USING (
  tenant_id = current_setting('app.tenant_id', true)
);
