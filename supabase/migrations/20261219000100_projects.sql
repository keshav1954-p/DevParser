-- Independent of single-document workspaces. User-scoped, invoker-only RPC.
create table public.projects (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null default auth.uid() references auth.users on delete cascade,
 name text not null check(length(trim(name)) between 1 and 100), created_at timestamptz default now() not null
);
create index projects_owner on public.projects(owner_id,created_at desc);
create table public.project_sources (
 project_id uuid not null references public.projects on delete cascade,
 content text not null check(length(content) between 1 and 32000),
 digest text not null,
 primary key(project_id,digest)
);
create function public.hash_source() returns trigger language plpgsql set search_path='' as $$
begin new.digest=encode(sha256(convert_to(new.content,'UTF8')),'hex');return new;end $$;
revoke execute on function public.hash_source from public,anon,authenticated;
create trigger compute_hash before insert on public.project_sources for each row execute function public.hash_source();
create table public.snapshots (
 id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects on delete cascade,
 parent uuid, manifest jsonb not null check(jsonb_typeof(manifest)='array' and jsonb_array_length(manifest) between 1 and 64),
 origin jsonb, created_at timestamptz not null default now(),
 unique(project_id,id), unique nulls not distinct(project_id,parent),
 foreign key(project_id,parent) references public.snapshots(project_id,id)
);
create index snapshot_recent on public.snapshots(project_id,created_at desc);
create table public.project_runs (
 id uuid primary key default gen_random_uuid(), project_id uuid not null, snapshot_id uuid not null,
 kind text not null check(kind in ('index','proposal','analysis')), report jsonb not null check(octet_length(report::text)<=4000000),
 created_at timestamptz not null default now(),
 foreign key(project_id,snapshot_id) references public.snapshots(project_id,id) on delete cascade
);
create index project_history on public.project_runs(project_id,snapshot_id,created_at desc);
do $$
declare t text; p text;
begin
 foreach t in array array['projects','project_sources','snapshots','project_runs'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 p:=case when t='projects' then 'owner_id=(select auth.uid())' else 'project_id in (select id from public.projects where owner_id=(select auth.uid()))' end;
 execute format('create policy own_read on public.%I for select to authenticated using (%s)',t,p);
 execute format('create policy own_append on public.%I for insert to authenticated with check (%s)',t,p);
 if t in ('projects','project_runs') then
 execute format('grant delete on public.%I to authenticated',t);
 execute format('create policy own_remove on public.%I for delete to authenticated using (%s)',t,p);
 end if;
 end loop;
end $$;
grant insert(name) on public.projects to authenticated;
grant insert(project_id,content) on public.project_sources to authenticated;
grant insert(project_id,parent,manifest,origin) on public.snapshots to authenticated;
grant insert(project_id,snapshot_id,kind,report) on public.project_runs to authenticated;
create function public.append_snapshot(title text,previous uuid,files jsonb,metadata jsonb)
returns public.snapshots language plpgsql security invoker set search_path='' as $$
declare project uuid; saved public.snapshots; entry jsonb; listing jsonb='[]'; hash text;
begin
 if previous is null then
 insert into public.projects(name) values(title) returning id into project;
 else
 select project_id into strict project from public.snapshots where id=previous;
 end if;
 for entry in select value from jsonb_array_elements(files) loop
 hash=encode(sha256(convert_to(entry->>'code','UTF8')),'hex');
 insert into public.project_sources(project_id,content) values(project,entry->>'code') on conflict do nothing;
 listing=listing||jsonb_build_array(jsonb_build_object('path',entry->>'path','hash',hash));
 end loop;
 insert into public.snapshots(project_id,parent,manifest,origin) values(project,previous,listing,metadata) returning * into saved;
 return saved;
end $$;
revoke execute on function public.append_snapshot from public,anon;
grant execute on function public.append_snapshot to authenticated;

-- Resumable, client-driven one-file leases. No in-process background queue.
create table public.project_jobs(
 id uuid primary key default gen_random_uuid(),project_id uuid not null,snapshot_id uuid not null,
 status text not null default 'queued' check(status in ('queued','running','completed','cancelled','failed')),
 records jsonb not null default '[]' check(jsonb_typeof(records)='array' and octet_length(records::text)<=6000000),
 version int not null default 0, lease_until timestamptz,created_at timestamptz not null default now(),
 foreign key(project_id,snapshot_id) references public.snapshots(project_id,id) on delete cascade);
create index jobs_snapshot on public.project_jobs(project_id,snapshot_id,created_at desc);
alter table public.project_jobs enable row level security;
revoke all on public.project_jobs from public,anon,authenticated;
grant select,insert(project_id,snapshot_id),update(status,records,version,lease_until),delete on public.project_jobs to authenticated;
create policy owned_jobs on public.project_jobs for all to authenticated
 using(project_id in (select id from public.projects where owner_id=(select auth.uid())))
 with check(project_id in (select id from public.projects where owner_id=(select auth.uid())));
