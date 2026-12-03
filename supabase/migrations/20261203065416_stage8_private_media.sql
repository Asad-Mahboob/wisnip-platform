-- Private, content-addressed assets shared by authorized Wisnip administrators.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'wisnip-stage8-media', 'wisnip-stage8-media', false, 67108864,
  array['model/gltf-binary', 'image/png', 'image/jpeg', 'image/webp', 'image/ktx2',
        'audio/wav', 'audio/mpeg', 'audio/ogg', 'font/woff2', 'font/ttf', 'video/mp4']
)
on conflict (id) do nothing;

create policy "Stage 8 media admin read"
on storage.objects for select to authenticated
using (
  bucket_id = 'wisnip-stage8-media'
  and (select public.wisnip_current_admin_role()) = 'super_admin'
);

create policy "Stage 8 media admin insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'wisnip-stage8-media'
  and name ~ '^[a-f0-9]{64}[.](glb|png|jpg|jpeg|webp|ktx2|wav|mp3|ogg|woff2|ttf|mp4)$'
  and (select public.wisnip_current_admin_role()) = 'super_admin'
);
