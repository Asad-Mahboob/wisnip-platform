-- Resolve the eligible member once per statement. NULL still denies access for
-- anonymous sessions and for sessions without a user ID.
alter policy own_profile on public.wisnip_profiles with check (
  user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
);

alter policy create_post on public.wisnip_posts with check (
  user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
  and (content_id is null or public.wisnip_public_target(content_id, array['flow', 'journey', 'journey-item']))
  and (subject_id is null or public.wisnip_public_target(subject_id, array['subject']))
  and (topic_id is null or public.wisnip_public_target(topic_id, array['topic']))
  and (at_seconds is null or content_id is not null)
  -- The ownership check above already equates the row's user_id with auth.uid().
  and (image_path is null or split_part(image_path, '/', 1) = user_id::text)
);

alter policy read_own_flow_history on public.wisnip_flow_history using (
  user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
);

alter policy add_own_reaction on public.wisnip_reactions with check (
  user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
  and (public.wisnip_public_target(target, array['flow', 'journey', 'journey-item'])
    or exists (select 1 from public.wisnip_posts where id = target))
);

alter policy own_follows on public.wisnip_follows with check (
  user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
);

alter policy write_own_history on public.wisnip_history with check (
  user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
  and public.wisnip_public_target(entry_id, array['journey', 'journey-item'])
  and public.public_production(entry_id, revision_id) is not null
);

-- This policy exists on the audited deployment but is absent from the clean
-- repository schema. Preserve the effective delete grants in either case.
do $$
begin
  if exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = 'wisnip_posts'
      and policyname = 'delete_own_post' and cmd = 'DELETE'
  ) then
    alter policy delete_own_post on public.wisnip_posts using (
      user_id = (select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end)
    );
  end if;
end
$$;

-- The former SELECT and ALL policies combined permissively. Keep that union
-- for reads and keep ai.configure as the requirement for every write.
alter policy ai_providers_read on public.ai_providers using (
  (select public.wisnip_has_capability('ai.use') or public.wisnip_has_capability('ai.configure'))
);
drop policy ai_providers_manage on public.ai_providers;
create policy ai_providers_insert on public.ai_providers for insert to authenticated
  with check ((select public.wisnip_has_capability('ai.configure')));
create policy ai_providers_update on public.ai_providers for update to authenticated
  using ((select public.wisnip_has_capability('ai.configure')))
  with check ((select public.wisnip_has_capability('ai.configure')));
create policy ai_providers_delete on public.ai_providers for delete to authenticated
  using ((select public.wisnip_has_capability('ai.configure')));

alter policy ai_models_read on public.ai_models using (
  (select public.wisnip_has_capability('ai.use') or public.wisnip_has_capability('ai.configure'))
);
drop policy ai_models_manage on public.ai_models;
create policy ai_models_insert on public.ai_models for insert to authenticated
  with check ((select public.wisnip_has_capability('ai.configure')));
create policy ai_models_update on public.ai_models for update to authenticated
  using ((select public.wisnip_has_capability('ai.configure')))
  with check ((select public.wisnip_has_capability('ai.configure')));
create policy ai_models_delete on public.ai_models for delete to authenticated
  using ((select public.wisnip_has_capability('ai.configure')));
