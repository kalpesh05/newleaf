/** @type {import("next").NextConfig} */
const nextConfig = {
  // Preserves existing <img> behavior; remove once migrated to next/image
  images: { unoptimized: true },
};

export default nextConfig;
