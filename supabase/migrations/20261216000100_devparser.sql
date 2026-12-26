create table public.workspaces (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null default auth.uid() references auth.users on delete cascade,
 name text not null check(length(trim(name)) between 1 and 120),
 description text not null default '' check(length(description)<=1000),
 language text not null default 'python' check(language='python'),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index workspace_owner on public.workspaces(user_id,updated_at desc);

create table public.revisions (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces on delete cascade,
 parent_revision_id uuid, revision_number integer not null check(revision_number>0),
 source_code text not null check(length(source_code)<=32000),
 source_hash text not null,
 filename text not null default 'scratch.py' check(filename ~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}[.]py$'),
 change_summary text not null default '' check(length(change_summary)<=500),
 created_at timestamptz not null default now(),
 unique(workspace_id,id), unique(workspace_id,revision_number),
 foreign key(workspace_id,parent_revision_id) references public.revisions(workspace_id,id)
);
create index revision_parent on public.revisions(workspace_id,parent_revision_id);

-- One timeline, with typed fields for refactoring only.
create table public.runs (
 id uuid primary key default gen_random_uuid(), workspace_id uuid not null,
 revision_id uuid not null, resulting_revision_id uuid,
 analysis_type text not null check(analysis_type in ('analyze','parse','explain','review','refactor','apply','validate')),
 provider text check(provider in ('ollama','gemini')), model text,
 status text not null check(length(status)<=80), report jsonb not null,
 schema_version int not null default 1, duration_ms integer not null check(duration_ms>=0),
 mode text check(mode in ('conservative','balanced','aggressive')),
 proposed_changes jsonb, accepted_changes jsonb, validation_report jsonb,
 created_at timestamptz not null default now(),
 foreign key(workspace_id,revision_id) references public.revisions(workspace_id,id) on delete cascade,
 foreign key(workspace_id,resulting_revision_id) references public.revisions(workspace_id,id) on delete cascade
);
create index runs_source on public.runs(workspace_id,revision_id);
create index runs_target on public.runs(workspace_id,resulting_revision_id);
create index runs_recent on public.runs(workspace_id,created_at desc);
create table public.preferences (
 user_id uuid primary key default auth.uid() references auth.users on delete cascade,
 theme text not null default 'dark' check(theme in ('light','dark')),
 default_language text not null default 'python' check(default_language='python'),
 explanation_level text not null default 'intermediate' check(explanation_level in ('beginner','intermediate','advanced')),
 refactoring_mode text not null default 'balanced' check(refactoring_mode in ('conservative','balanced','aggressive')),
 preferred_provider text not null default 'ollama' check(preferred_provider in ('gemini','ollama')),
 save_history boolean not null default false, cloud_processing_consent boolean not null default false,
 updated_at timestamptz not null default now()
);
create table public.usage_events (
 id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users on delete cascade,
 operation text not null check(operation in ('analyze','parse','explain','review','refactor','apply','validate','upload')),
 provider text check(provider in ('ollama','gemini')), status text not null check(status in ('completed','failed','partial')),
 duration_ms integer not null check(duration_ms>=0),input_tokens int,output_tokens int,
 created_at timestamptz not null default now()
);
create index usage_owner on public.usage_events(user_id,created_at desc);

do $$
declare t text; predicate text;
begin
 foreach t in array array['workspaces','revisions','runs','preferences','usage_events'] loop
   execute format('alter table public.%I enable row level security',t);
   execute format('revoke all on public.%I from public, anon, authenticated',t);
   execute format('grant select on public.%I to authenticated',t);
   predicate := case when t in ('revisions','runs') then
     'workspace_id in (select id from public.workspaces where user_id=(select auth.uid()))'
     else 'user_id=(select auth.uid())' end;
   execute format('create policy read_own on public.%I for select to authenticated using (%s)',t,predicate);
   execute format('create policy insert_own on public.%I for insert to authenticated with check (%s)',t,predicate);
   if t in ('workspaces','preferences') then
     execute format('create policy update_own on public.%I for update to authenticated using (%s) with check (%s)',t,predicate,predicate);
   end if;
   if t in ('workspaces','runs','preferences') then
     execute format('grant delete on public.%I to authenticated',t);
     execute format('create policy delete_own on public.%I for delete to authenticated using (%s)',t,predicate);
   end if;
 end loop;
end $$;
grant insert(name,description),update(name,description) on public.workspaces to authenticated;
grant insert(workspace_id,parent_revision_id,source_code,filename,change_summary) on public.revisions to authenticated;
grant insert(workspace_id,revision_id,resulting_revision_id,analysis_type,provider,model,status,report,duration_ms,mode,proposed_changes,accepted_changes,validation_report) on public.runs to authenticated;
grant insert(theme,explanation_level,refactoring_mode,preferred_provider,save_history,cloud_processing_consent),
 update(theme,explanation_level,refactoring_mode,preferred_provider,save_history,cloud_processing_consent) on public.preferences to authenticated;
grant insert(operation,provider,status,duration_ms,input_tokens,output_tokens) on public.usage_events to authenticated;

create function public.touch_devparser() returns trigger language plpgsql set search_path='' as $$
begin new.updated_at=clock_timestamp(); return new; end $$;
create trigger touch before update on public.workspaces for each row execute function public.touch_devparser();
create trigger touch before update on public.preferences for each row execute function public.touch_devparser();

create function public.number_revision() returns trigger language plpgsql set search_path='' as $$
declare head public.revisions;
begin
 update public.workspaces set name=name where id=new.workspace_id;
 if not found then raise insufficient_privilege; end if;
 select * into head from public.revisions where workspace_id=new.workspace_id order by revision_number desc limit 1;
 if new.parent_revision_id is distinct from head.id then raise unique_violation; end if;
 new.source_hash=encode(sha256(convert_to(new.source_code,'UTF8')),'hex');
 new.revision_number=coalesce(head.revision_number,0)+1;
 return new;
end $$;
create trigger number_revision before insert on public.revisions for each row execute function public.number_revision();

create function public.save_revision(w uuid,parent uuid,content text,file_name text,summary text,
 title text default null,details text default '',run jsonb default null)
returns public.revisions language plpgsql security invoker set search_path='' as $$
declare saved public.revisions;
begin
 if w is null then
  insert into public.workspaces(name,description) values(title,details) returning id into w;
 end if;
 insert into public.revisions(workspace_id,parent_revision_id,source_code,filename,change_summary)
 values(w,parent,content,file_name,summary) returning * into saved;
 if run is not null then
  insert into public.runs(workspace_id,revision_id,resulting_revision_id,analysis_type,provider,model,status,report,duration_ms,mode,proposed_changes,accepted_changes,validation_report)
  values(w,parent,saved.id,'apply',run->>'provider',run->>'model',run->>'status',run->'report',(run->>'duration_ms')::int,
  run->>'mode',run->'proposed_changes',run->'accepted_changes',run->'validation_report');
 end if;
 return saved;
end $$;
revoke execute on function public.save_revision,public.touch_devparser,public.number_revision from public,anon;
grant execute on function public.save_revision to authenticated;
