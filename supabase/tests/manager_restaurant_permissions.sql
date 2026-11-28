do $$
declare
    restaurant uuid := gen_random_uuid();
    unrelated_restaurant uuid := gen_random_uuid();
    manager uuid := gen_random_uuid();
    waiter uuid := gen_random_uuid();
    product uuid := gen_random_uuid();
    unrelated_staff_id bigint;
    manager_staff_id bigint;
    waiter_staff_id bigint;
    invite jsonb;
    access record;
    changed integer;
    blocked boolean;
begin
    insert into auth.users(id, email, raw_user_meta_data) values
        (restaurant, restaurant || '@example.invalid', '{"role":"negocio","business_name":"Restaurante QA"}'),
        (unrelated_restaurant, unrelated_restaurant || '@example.invalid', '{"role":"negocio","business_name":"Otro negocio QA"}'),
        (manager, manager || '@example.invalid', '{"role":"cliente"}'),
        (waiter, waiter || '@example.invalid', '{"role":"cliente"}');
    insert into public.restaurant_staff(restaurant_id, user_id, staff_role, is_active,
        can_create_orders, can_view_kitchen, can_close_accounts, can_manage_delivery, can_deliver_orders)
    values (restaurant, manager, 'manager', true, false, false, false, false, false)
    returning id into manager_staff_id;
    insert into public.restaurant_staff(restaurant_id, user_id, staff_role, is_active)
    values (restaurant, waiter, 'waiter', true)
    returning id into waiter_staff_id;
    insert into public.restaurant_staff(restaurant_id, user_id, staff_role, is_active)
    values (unrelated_restaurant, manager, 'waiter', true)
    returning id into unrelated_staff_id;

    perform set_config('request.jwt.claim.sub', manager::text, true);
    execute 'set local role authenticated';
    select * into access from public.get_my_restaurant_access();
    assert access.restaurant_id = restaurant and access.staff_role = 'manager';
    assert access.can_create_orders and access.can_view_kitchen and access.can_close_accounts and access.can_manage_delivery;
    assert public.can_manage_restaurant(restaurant) and not public.can_manage_restaurant(unrelated_restaurant);
    assert public.has_restaurant_permission(restaurant, 'close_accounts');
    assert public.has_restaurant_access(restaurant, array['owner']);
    assert not public.is_platform_admin();
    assert not exists(select from public.profiles where id = restaurant);

    perform public.update_restaurant_settings(restaurant, '{"business_name":"Nombre actualizado","phone":"5512345678"}');
    assert public.get_restaurant_settings(restaurant)->>'business_name' = 'Nombre actualizado';
    assert not (public.get_restaurant_settings(restaurant) ? 'email');
    assert public.get_restaurant_settings(unrelated_restaurant) is null;
    blocked := false;
    begin
        perform public.update_restaurant_settings(unrelated_restaurant, '{"business_name":"Fuera del negocio"}');
    exception when insufficient_privilege then blocked := true;
    end;
    assert blocked;
    blocked := false;
    begin
        perform public.update_restaurant_settings(restaurant, '{"role":"cliente"}');
    exception when invalid_parameter_value then blocked := true;
    end;
    assert blocked;

    insert into public.menu_categories(restaurant_id, name) values (restaurant, 'Carta QA');
    perform public.save_menu_product(product, '{"name":"Sopa","category":"Carta QA","price":75}');
    update public.products set is_available = false where id = product;
    get diagnostics changed = row_count;
    assert changed = 1;
    perform public.archive_menu_product(product);
    assert exists(select from public.products where id = product and is_archived);
    assert public.can_manage_restaurant_media(restaurant::text || '/business/menu.webp');
    assert not public.can_manage_restaurant_media(unrelated_restaurant::text || '/business/menu.webp');
    assert not public.can_manage_restaurant_media('invalid-prefix/image.webp');

    invite := public.create_staff_invite('cashier');
    assert exists(select from public.restaurant_staff_invites
        where restaurant_id = restaurant and created_by = manager and code = invite->>'code');
    assert exists(select from public.list_restaurant_staff() where id = waiter_staff_id);
    assert not exists(select from public.list_restaurant_staff() where id = unrelated_staff_id);
    perform public.set_staff_active(waiter_staff_id, false);
    assert exists(select from public.list_restaurant_staff() where id = waiter_staff_id and not is_active);
    perform public.get_report_bounds(restaurant, current_date, current_date);
    blocked := false;
    begin
        perform public.get_report_bounds(unrelated_restaurant, current_date, current_date);
    exception when raise_exception then blocked := sqlerrm = 'Sin permiso para ver reportes';
    end;
    assert blocked;

    perform set_config('request.jwt.claim.sub', restaurant::text, true);
    perform public.set_staff_active(manager_staff_id, false);
    perform set_config('request.jwt.claim.sub', manager::text, true);
    assert not public.can_manage_restaurant(restaurant);
    assert not public.has_restaurant_permission(restaurant, 'close_accounts');
    assert public.get_restaurant_settings(restaurant) is null;
    execute 'reset role';
end;
$$;
