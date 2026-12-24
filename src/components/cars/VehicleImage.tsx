import React, { useEffect, useState } from 'react';
import type { ImgHTMLAttributes } from 'react';
import { CARS_DATA } from '../../data/cars';

const DEFAULT_IMAGE = '/images/car_hero_banner_1794399931970.jpg';

export const fallbackVehicleImage = (carId?: string) =>
  CARS_DATA.find((car) => car.id === carId)?.imageUrl || DEFAULT_IMAGE;

type VehicleImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError'> & {
  src?: string | null;
  fallbackSrc?: string;
};

export const VehicleImage: React.FC<VehicleImageProps> = ({ src, fallbackSrc = DEFAULT_IMAGE, ...props }) => {
  const [usingFallback, setUsingFallback] = useState(!src);
  const [usingDefaultFallback, setUsingDefaultFallback] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  useEffect(() => {
    setUsingFallback(!src);
    setUsingDefaultFallback(false);
    setFallbackFailed(false);
  }, [src, fallbackSrc]);

  if (fallbackFailed) return null;

  const imageSrc = usingDefaultFallback ? DEFAULT_IMAGE : usingFallback ? fallbackSrc : src ?? fallbackSrc;
  return (
    <img
      {...props}
      src={imageSrc}
      onError={() => {
        if (!usingFallback && src) {
          setUsingFallback(true);
        } else if (!usingDefaultFallback && fallbackSrc !== DEFAULT_IMAGE) {
          setUsingDefaultFallback(true);
        } else {
          setFallbackFailed(true);
        }
      }}
    />
  );
};
