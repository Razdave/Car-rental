-- Aurevon — photos for chauffeur vehicles. Paths are served from the web app (public/images/fleet) or can be any
-- https URL / Storage path. The current photos are licensed stand-ins (credited in the app); replace them with
-- photos of your own vehicles.
alter table public.ride_classes add column if not exists image_path text not null default '';

update public.ride_classes c set image_path = v.path
from (values
  ('mercedes-s-class',          '/images/fleet/mercedes-s-class.jpg'),
  ('bmw-7-series',              '/images/fleet/bmw-7-series.jpg'),
  ('audi-a8',                   '/images/fleet/audi-a8.jpg'),
  ('genesis-g90',               '/images/fleet/genesis-g90.jpg'),
  ('mercedes-gls',              '/images/fleet/mercedes-gls.jpg'),
  ('range-rover-autobiography', '/images/fleet/range-rover-autobiography.jpg'),
  ('lexus-lx-600',              '/images/fleet/lexus-lx-600.jpg'),
  ('toyota-land-cruiser-300',   '/images/fleet/toyota-lc300.jpg'),
  ('toyota-alphard',            '/images/fleet/toyota-alphard.jpg'),
  ('cadillac-escalade',         '/images/fleet/cadillac-escalade-2025.jpg'),
  ('toyota-prado',              '/images/fleet/toyota-prado.jpg'),
  ('lexus-gx',                  '/images/fleet/lexus-gx460.jpg'),
  ('bmw-x7',                    '/images/fleet/bmw-x7.jpg'),
  ('nissan-patrol',             '/images/fleet/nissan-patrol.jpg'),
  ('infiniti-qx80',             '/images/fleet/infiniti-qx80.jpg')
) as v(id, path)
where c.id = v.id and c.image_path = '';
