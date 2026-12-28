-- Enforce the integer scoring contract on new writes. Keep existing rules
-- available for review if any older stored values need correction.
alter table public.scoring_systems
  add constraint scoring_nonnegative_points check (
    array_position(points, null) is null and 0 <= all(points)
    and bonus_pole >= 0 and bonus_fastest_lap >= 0
  ) not valid;
