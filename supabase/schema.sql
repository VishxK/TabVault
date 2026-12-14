create table if not exists public.user_categories (
    user_id uuid not null references auth.users (id) on delete cascade,
    id text not null,
    name text not null,
    icon text not null default 'folder',
    position integer not null default 0,
    primary key (user_id, id),
    constraint user_categories_reserved_ids check (id not in ('all', 'starred'))
);

create table if not exists public.user_bookmarks (
    user_id uuid not null references auth.users (id) on delete cascade,
    id text not null,
    title text not null,
    url text not null,
    category text not null,
    tags text[] not null default '{}',
    notes text not null default '',
    is_favorite boolean not null default false,
    created_at bigint not null,
    position integer not null default 0,
    primary key (user_id, id)
);

alter table public.user_categories enable row level security;
alter table public.user_bookmarks enable row level security;

grant select, insert, update, delete on public.user_categories to authenticated;
grant select, insert, update, delete on public.user_bookmarks to authenticated;
revoke all on public.user_categories from anon;
revoke all on public.user_bookmarks from anon;

drop policy if exists "Users manage their own categories" on public.user_categories;
create policy "Users manage their own categories"
    on public.user_categories
    for all
    to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their own bookmarks" on public.user_bookmarks;
create policy "Users manage their own bookmarks"
    on public.user_bookmarks
    for all
    to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);
