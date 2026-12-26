/**
 * Real-world runway threshold & true heading geometry for major commercial airports.
 * Used to assign live aircraft to specific takeoff/landing runways and compute
 * queue positions relative to each runway threshold.
 * For airports not listed here, runwayQueueManager falls back cleanly to heading-derived runway IDs.
 */
export const AIRPORT_RUNWAYS = Object.freeze({
  SFO: [
    { id: '28R', headingDeg: 284, threshLat: 37.6135, threshLon: -122.3571, endLat: 37.6288, endLon: -122.3934, role: 'both' },
    { id: '10L', headingDeg: 104, threshLat: 37.6288, threshLon: -122.3934, endLat: 37.6135, endLon: -122.3571, role: 'both' },
    { id: '28L', headingDeg: 284, threshLat: 37.6116, threshLon: -122.3583, endLat: 37.6266, endLon: -122.3938, role: 'both' },
    { id: '10R', headingDeg: 104, threshLat: 37.6266, threshLon: -122.3938, endLat: 37.6116, endLon: -122.3583, role: 'both' },
    { id: '01R', headingDeg: 14, threshLat: 37.6097, threshLon: -122.3765, endLat: 37.6311, endLon: -122.3646, role: 'departure' },
    { id: '19L', headingDeg: 194, threshLat: 37.6311, threshLon: -122.3646, endLat: 37.6097, endLon: -122.3765, role: 'arrival' },
    { id: '01L', headingDeg: 14, threshLat: 37.6122, threshLon: -122.3788, endLat: 37.6312, endLon: -122.3682, role: 'departure' },
    { id: '19R', headingDeg: 194, threshLat: 37.6312, threshLon: -122.3682, endLat: 37.6122, endLon: -122.3788, role: 'arrival' },
  ],
  SJC: [
    { id: '30L', headingDeg: 306, threshLat: 37.3515, threshLon: -121.9154, endLat: 37.3729, endLon: -121.9410, role: 'both' },
    { id: '12R', headingDeg: 126, threshLat: 37.3729, threshLon: -121.9410, endLat: 37.3515, endLon: -121.9154, role: 'both' },
    { id: '30R', headingDeg: 306, threshLat: 37.3531, threshLon: -121.9136, endLat: 37.3746, endLon: -121.9392, role: 'both' },
    { id: '12L', headingDeg: 126, threshLat: 37.3746, threshLon: -121.9392, endLat: 37.3531, endLon: -121.9136, role: 'both' },
  ],
  OAK: [
    { id: '30', headingDeg: 298, threshLat: 37.7037, threshLon: -122.2121, endLat: 37.7212, endLon: -122.2442, role: 'both' },
    { id: '12', headingDeg: 118, threshLat: 37.7212, threshLon: -122.2442, endLat: 37.7037, endLon: -122.2121, role: 'both' },
    { id: '28R', headingDeg: 280, threshLat: 37.7286, threshLon: -122.2039, endLat: 37.7347, endLon: -122.2248, role: 'both' },
    { id: '28L', headingDeg: 280, threshLat: 37.7254, threshLon: -122.2055, endLat: 37.7310, endLon: -122.2245, role: 'both' },
  ],
  LAX: [
    { id: '24R', headingDeg: 251, threshLat: 33.9521, threshLon: -118.4018, endLat: 33.9467, endLon: -118.4312, role: 'arrival' },
    { id: '24L', headingDeg: 251, threshLat: 33.9502, threshLon: -118.3976, endLat: 33.9445, endLon: -118.4310, role: 'departure' },
    { id: '25R', headingDeg: 251, threshLat: 33.9373, threshLon: -118.3827, endLat: 33.9306, endLon: -118.4227, role: 'departure' },
    { id: '25L', headingDeg: 251, threshLat: 33.9351, threshLon: -118.3829, endLat: 33.9287, endLon: -118.4193, role: 'arrival' },
    { id: '06L', headingDeg: 71, threshLat: 33.9467, threshLon: -118.4312, endLat: 33.9521, endLon: -118.4018, role: 'both' },
    { id: '07R', headingDeg: 71, threshLat: 33.9287, threshLon: -118.4193, endLat: 33.9351, endLon: -118.3829, role: 'both' },
  ],
  EWR: [
    { id: '22R', headingDeg: 219, threshLat: 40.7025, threshLon: -74.1622, endLat: 40.6753, endLon: -74.1795, role: 'arrival' },
    { id: '22L', headingDeg: 219, threshLat: 40.7023, threshLon: -74.1585, endLat: 40.6776, endLon: -74.1742, role: 'departure' },
    { id: '04L', headingDeg: 39, threshLat: 40.6753, threshLon: -74.1795, endLat: 40.7025, endLon: -74.1622, role: 'departure' },
    { id: '04R', headingDeg: 39, threshLat: 40.6776, threshLon: -74.1742, endLat: 40.7023, endLon: -74.1585, role: 'arrival' },
    { id: '29', headingDeg: 288, threshLat: 40.7012, threshLon: -74.1565, endLat: 40.7028, endLon: -74.1807, role: 'both' },
  ],
  JFK: [
    { id: '31L', headingDeg: 301, threshLat: 40.6253, threshLon: -73.7623, endLat: 40.6499, endLon: -73.8065, role: 'departure' },
    { id: '13R', headingDeg: 121, threshLat: 40.6499, threshLon: -73.8065, endLat: 40.6253, endLon: -73.7623, role: 'departure' },
    { id: '31R', headingDeg: 301, threshLat: 40.6388, threshLon: -73.7536, endLat: 40.6562, endLon: -73.7848, role: 'arrival' },
    { id: '13L', headingDeg: 121, threshLat: 40.6562, threshLon: -73.7848, endLat: 40.6388, endLon: -73.7536, role: 'arrival' },
    { id: '22L', headingDeg: 211, threshLat: 40.6512, threshLon: -73.7592, endLat: 40.6290, endLon: -73.7773, role: 'arrival' },
    { id: '22R', headingDeg: 211, threshLat: 40.6596, threshLon: -73.7738, endLat: 40.6305, endLon: -73.7975, role: 'departure' },
    { id: '04L', headingDeg: 31, threshLat: 40.6305, threshLon: -73.7975, endLat: 40.6596, endLon: -73.7738, role: 'departure' },
    { id: '04R', headingDeg: 31, threshLat: 40.6290, threshLon: -73.7773, endLat: 40.6512, endLon: -73.7592, role: 'arrival' },
  ],
  LGA: [
    { id: '04', headingDeg: 32, threshLat: 40.7692, threshLon: -73.8841, endLat: 40.7854, endLon: -73.8707, role: 'both' },
    { id: '22', headingDeg: 212, threshLat: 40.7854, threshLon: -73.8707, endLat: 40.7692, endLon: -73.8841, role: 'both' },
    { id: '13', headingDeg: 122, threshLat: 40.7823, threshLon: -73.8785, endLat: 40.7721, endLon: -73.8571, role: 'both' },
    { id: '31', headingDeg: 302, threshLat: 40.7721, threshLon: -73.8571, endLat: 40.7823, endLon: -73.8785, role: 'both' },
  ],
  ORD: [
    { id: '28R', headingDeg: 271, threshLat: 41.9690, threshLon: -87.8783, endLat: 41.9691, endLon: -87.9261, role: 'departure' },
    { id: '28C', headingDeg: 271, threshLat: 41.9660, threshLon: -87.8820, endLat: 41.9661, endLon: -87.9218, role: 'arrival' },
    { id: '27R', headingDeg: 271, threshLat: 42.0029, threshLon: -87.8935, endLat: 42.0029, endLon: -87.9212, role: 'arrival' },
    { id: '27L', headingDeg: 271, threshLat: 41.9840, threshLon: -87.8878, endLat: 41.9840, endLon: -87.9154, role: 'both' },
    { id: '10L', headingDeg: 91, threshLat: 41.9691, threshLon: -87.9261, endLat: 41.9690, endLon: -87.8783, role: 'departure' },
    { id: '10C', headingDeg: 91, threshLat: 41.9661, threshLon: -87.9218, endLat: 41.9660, endLon: -87.8820, role: 'arrival' },
  ],
  SEA: [
    { id: '16L', headingDeg: 180, threshLat: 47.4638, threshLon: -122.3078, endLat: 47.4311, endLon: -122.3078, role: 'departure' },
    { id: '16C', headingDeg: 180, threshLat: 47.4638, threshLon: -122.3111, endLat: 47.4380, endLon: -122.3111, role: 'both' },
    { id: '16R', headingDeg: 180, threshLat: 47.4638, threshLon: -122.3177, endLat: 47.4404, endLon: -122.3177, role: 'arrival' },
    { id: '34R', headingDeg: 0, threshLat: 47.4311, threshLon: -122.3078, endLat: 47.4638, endLon: -122.3078, role: 'departure' },
    { id: '34L', headingDeg: 0, threshLat: 47.4404, threshLon: -122.3177, endLat: 47.4638, endLon: -122.3177, role: 'arrival' },
  ],
  HND: [
    { id: '34L', headingDeg: 337, threshLat: 35.5349, threshLon: 139.7767, endLat: 35.5600, endLon: 139.7664, role: 'arrival' },
    { id: '34R', headingDeg: 337, threshLat: 35.5459, threshLon: 139.7966, endLat: 35.5736, endLon: 139.7848, role: 'both' },
    { id: '05', headingDeg: 47, threshLat: 35.5180, threshLon: 139.7798, endLat: 35.5332, endLon: 139.8002, role: 'departure' },
    { id: '23', headingDeg: 227, threshLat: 35.5332, threshLon: 139.8002, endLat: 35.5180, endLon: 139.7798, role: 'both' },
    { id: '16R', headingDeg: 157, threshLat: 35.5600, threshLon: 139.7664, endLat: 35.5349, endLon: 139.7767, role: 'departure' },
    { id: '16L', headingDeg: 157, threshLat: 35.5736, threshLon: 139.7848, endLat: 35.5459, endLon: 139.7966, role: 'arrival' },
    { id: '22', headingDeg: 227, threshLat: 35.5529, threshLon: 139.7800, endLat: 35.5378, endLon: 139.7595, role: 'arrival' },
    { id: '04', headingDeg: 47, threshLat: 35.5378, threshLon: 139.7595, endLat: 35.5529, endLon: 139.7800, role: 'both' },
  ],
  NRT: [
    { id: '34L', headingDeg: 336, threshLat: 35.7540, threshLon: 140.3886, endLat: 35.7873, endLon: 140.3712, role: 'both' },
    { id: '34R', headingDeg: 336, threshLat: 35.7745, threshLon: 140.4090, endLat: 35.7950, endLon: 140.3982, role: 'both' },
    { id: '16R', headingDeg: 156, threshLat: 35.7873, threshLon: 140.3712, endLat: 35.7540, endLon: 140.3886, role: 'both' },
    { id: '16L', headingDeg: 156, threshLat: 35.7950, threshLon: 140.3982, endLat: 35.7745, endLon: 140.4090, role: 'both' },
  ],
  CDG: [
    { id: '08L', headingDeg: 85, threshLat: 48.9953, threshLon: 2.5455, endLat: 48.9987, endLon: 2.6020, role: 'departure' },
    { id: '26R', headingDeg: 265, threshLat: 48.9987, threshLon: 2.6020, endLat: 48.9953, endLon: 2.5455, role: 'departure' },
    { id: '08R', headingDeg: 85, threshLat: 48.9929, threshLon: 2.5657, endLat: 48.9949, endLon: 2.6024, role: 'arrival' },
    { id: '26L', headingDeg: 265, threshLat: 48.9949, threshLon: 2.6024, endLat: 48.9929, endLon: 2.5657, role: 'arrival' },
    { id: '09L', headingDeg: 85, threshLat: 49.0247, threshLon: 2.5249, endLat: 49.0267, endLon: 2.5617, role: 'arrival' },
    { id: '27R', headingDeg: 265, threshLat: 49.0267, threshLon: 2.5617, endLat: 49.0247, endLon: 2.5249, role: 'arrival' },
    { id: '09R', headingDeg: 85, threshLat: 49.0206, threshLon: 2.5131, endLat: 49.0237, endLon: 2.5703, role: 'departure' },
    { id: '27L', headingDeg: 265, threshLat: 49.0237, threshLon: 2.5703, endLat: 49.0206, endLon: 2.5131, role: 'departure' },
  ],
  ORY: [
    { id: '06', headingDeg: 62, threshLat: 48.7212, threshLon: 2.3205, endLat: 48.7355, endLon: 2.3607, role: 'both' },
    { id: '24', headingDeg: 242, threshLat: 48.7355, threshLon: 2.3607, endLat: 48.7212, endLon: 2.3205, role: 'both' },
    { id: '07', headingDeg: 75, threshLat: 48.7194, threshLon: 2.3586, endLat: 48.7263, endLon: 2.3964, role: 'both' },
    { id: '25', headingDeg: 255, threshLat: 48.7263, threshLon: 2.3964, endLat: 48.7194, endLon: 2.3586, role: 'both' },
    { id: '02', headingDeg: 18, threshLat: 48.7175, threshLon: 2.3767, endLat: 48.7380, endLon: 2.3870, role: 'both' },
    { id: '20', headingDeg: 198, threshLat: 48.7380, threshLon: 2.3870, endLat: 48.7175, endLon: 2.3767, role: 'both' },
  ],
  SIN: [
    { id: '02L', headingDeg: 23, threshLat: 1.3490, threshLon: 103.9774, endLat: 1.3822, endLon: 103.9915, role: 'arrival' },
    { id: '20R', headingDeg: 203, threshLat: 1.3822, threshLon: 103.9915, endLat: 1.3490, endLon: 103.9774, role: 'arrival' },
    { id: '02C', headingDeg: 23, threshLat: 1.3288, threshLon: 103.9850, endLat: 1.3620, endLon: 103.9990, role: 'departure' },
    { id: '20C', headingDeg: 203, threshLat: 1.3620, threshLon: 103.9990, endLat: 1.3288, endLon: 103.9850, role: 'departure' },
    { id: '02R', headingDeg: 23, threshLat: 1.3224, threshLon: 103.9998, endLat: 1.3557, endLon: 104.0139, role: 'both' },
    { id: '20L', headingDeg: 203, threshLat: 1.3557, threshLon: 104.0139, endLat: 1.3224, endLon: 103.9998, role: 'both' },
  ],
  AMS: [
    { id: '18R', headingDeg: 183, threshLat: 52.3602, threshLon: 4.7117, endLat: 52.3286, endLon: 4.7088, role: 'arrival' },
    { id: '36L', headingDeg: 3, threshLat: 52.3286, threshLon: 4.7088, endLat: 52.3602, endLon: 4.7117, role: 'departure' },
    { id: '18C', headingDeg: 183, threshLat: 52.3314, threshLon: 4.7400, endLat: 52.3058, endLon: 4.7377, role: 'both' },
    { id: '36C', headingDeg: 3, threshLat: 52.3058, threshLon: 4.7377, endLat: 52.3314, endLon: 4.7400, role: 'both' },
    { id: '18L', headingDeg: 183, threshLat: 52.3162, threshLon: 4.7797, endLat: 52.2908, endLon: 4.7773, role: 'departure' },
    { id: '36R', headingDeg: 3, threshLat: 52.2908, threshLon: 4.7773, endLat: 52.3162, endLon: 4.7797, role: 'arrival' },
    { id: '06', headingDeg: 58, threshLat: 52.2891, threshLon: 4.7373, endLat: 52.3046, endLon: 4.7775, role: 'arrival' },
    { id: '24', headingDeg: 238, threshLat: 52.3046, threshLon: 4.7775, endLat: 52.2891, endLon: 4.7373, role: 'departure' },
    { id: '09', headingDeg: 87, threshLat: 52.3167, threshLon: 4.7477, endLat: 52.3184, endLon: 4.7969, role: 'departure' },
    { id: '27', headingDeg: 267, threshLat: 52.3184, threshLon: 4.7969, endLat: 52.3167, endLon: 4.7477, role: 'arrival' },
    { id: '04', headingDeg: 41, threshLat: 52.3004, threshLon: 4.7835, endLat: 52.3140, endLon: 4.8030, role: 'both' },
    { id: '22', headingDeg: 221, threshLat: 52.3140, threshLon: 4.8030, endLat: 52.3004, endLon: 4.7835, role: 'both' },
  ],
  SYD: [
    { id: '16R', headingDeg: 168, threshLat: -33.9301, threshLon: 151.1718, endLat: -33.9643, endLon: 151.1807, role: 'both' },
    { id: '34L', headingDeg: 348, threshLat: -33.9643, threshLon: 151.1807, endLat: -33.9301, endLon: 151.1718, role: 'both' },
    { id: '16L', headingDeg: 168, threshLat: -33.9517, threshLon: 151.1888, endLat: -33.9708, endLon: 151.1938, role: 'both' },
    { id: '34R', headingDeg: 348, threshLat: -33.9708, threshLon: 151.1938, endLat: -33.9517, endLon: 151.1888, role: 'both' },
    { id: '07', headingDeg: 74, threshLat: -33.9438, threshLon: 151.1636, endLat: -33.9378, endLon: 151.1889, role: 'both' },
    { id: '25', headingDeg: 254, threshLat: -33.9378, threshLon: 151.1889, endLat: -33.9438, endLon: 151.1636, role: 'both' },
  ],
  JNB: [
    { id: '03L', headingDeg: 16, threshLat: -26.1465, threshLon: 28.2343, endLat: -26.1118, endLon: 28.2450, role: 'departure' },
    { id: '21R', headingDeg: 196, threshLat: -26.1118, threshLon: 28.2450, endLat: -26.1465, endLon: 28.2343, role: 'departure' },
    { id: '03R', headingDeg: 15, threshLat: -26.1648, threshLon: 28.2482, endLat: -26.1352, endLon: 28.2573, role: 'arrival' },
    { id: '21L', headingDeg: 195, threshLat: -26.1352, threshLon: 28.2573, endLat: -26.1648, endLon: 28.2482, role: 'arrival' },
  ],
});

/**
 * Extended-centerline corridor geometry for secondary multi-airport metro peers (LBG, HPN, TEB,
 * ISP, XSP, JHB, RTM, EIN, BWU, HLA) so peer-traffic filtering covers global hubs without altering
 * AIRPORT_RUNWAYS UI state.
 */
export const PEER_CORRIDOR_RUNWAYS = Object.freeze({
  LBG: [
    { id: '07', headingDeg: 68, threshLat: 48.9648, threshLon: 2.4241, endLat: 48.9710, endLon: 2.4469 },
    { id: '25', headingDeg: 248, threshLat: 48.9710, threshLon: 2.4469, endLat: 48.9648, endLon: 2.4241 },
    { id: '03', headingDeg: 25, threshLat: 48.9487, threshLon: 2.4269, endLat: 48.9705, endLon: 2.4422 },
    { id: '21', headingDeg: 205, threshLat: 48.9705, threshLon: 2.4422, endLat: 48.9487, endLon: 2.4269 },
    { id: '09', headingDeg: 85, threshLat: 48.9637, threshLon: 2.4204, endLat: 48.9651, endLon: 2.4456 },
    { id: '27', headingDeg: 265, threshLat: 48.9651, threshLon: 2.4456, endLat: 48.9637, endLon: 2.4204 },
  ],
  HPN: [
    { id: '16', headingDeg: 150, threshLat: 41.0756, threshLon: -73.7133, endLat: 41.0600, endLon: -73.7014 },
    { id: '34', headingDeg: 330, threshLat: 41.0600, threshLon: -73.7014, endLat: 41.0756, endLon: -73.7133 },
    { id: '11', headingDeg: 102, threshLat: 41.0671, threshLon: -73.7158, endLat: 41.0644, endLon: -73.7000 },
    { id: '29', headingDeg: 282, threshLat: 41.0644, threshLon: -73.7000, endLat: 41.0671, endLon: -73.7158 },
  ],
  TEB: [
    { id: '01', headingDeg: 3, threshLat: 40.8386, threshLon: -74.0603, endLat: 40.8578, endLon: -74.0589 },
    { id: '19', headingDeg: 183, threshLat: 40.8578, threshLon: -74.0589, endLat: 40.8386, endLon: -74.0603 },
    { id: '06', headingDeg: 48, threshLat: 40.8467, threshLon: -74.0703, endLat: 40.8578, endLon: -74.0542 },
    { id: '24', headingDeg: 228, threshLat: 40.8578, threshLon: -74.0542, endLat: 40.8467, endLon: -74.0703 },
  ],
  ISP: [
    { id: '06', headingDeg: 47, threshLat: 40.7887, threshLon: -73.1125, endLat: 40.8013, endLon: -73.0945 },
    { id: '24', headingDeg: 227, threshLat: 40.8013, threshLon: -73.0945, endLat: 40.7887, endLon: -73.1125 },
    { id: '15R', headingDeg: 133, threshLat: 40.8013, threshLon: -73.1073, endLat: 40.7921, endLon: -73.0941 },
    { id: '33L', headingDeg: 313, threshLat: 40.7921, threshLon: -73.0941, endLat: 40.8013, endLon: -73.1073 },
  ],
  XSP: [
    { id: '03', headingDeg: 34, threshLat: 1.4104, threshLon: 103.8630, endLat: 1.4225, endLon: 103.8710 },
    { id: '21', headingDeg: 214, threshLat: 1.4225, threshLon: 103.8710, endLat: 1.4104, endLon: 103.8630 },
  ],
  JHB: [
    { id: '16', headingDeg: 160, threshLat: 1.6555, threshLon: 103.6639, endLat: 1.6233, endLon: 103.6756 },
    { id: '34', headingDeg: 340, threshLat: 1.6233, threshLon: 103.6756, endLat: 1.6555, endLon: 103.6639 },
  ],
  RTM: [
    { id: '06', headingDeg: 57, threshLat: 51.9531, threshLon: 4.4307, endLat: 51.9619, endLon: 4.4527 },
    { id: '24', headingDeg: 237, threshLat: 51.9619, threshLon: 4.4527, endLat: 51.9531, endLon: 4.4307 },
  ],
  EIN: [
    { id: '03', headingDeg: 34, threshLat: 51.4407, threshLon: 5.3642, endLat: 51.4594, endLon: 5.3847 },
    { id: '21', headingDeg: 214, threshLat: 51.4594, threshLon: 5.3847, endLat: 51.4407, endLon: 5.3642 },
  ],
  BWU: [
    { id: '11C', headingDeg: 124, threshLat: -33.9204, threshLon: 150.9851, endLat: -33.9264, endLon: 150.9959 },
    { id: '29C', headingDeg: 304, threshLat: -33.9264, threshLon: 150.9959, endLat: -33.9204, endLon: 150.9851 },
    { id: '11L', headingDeg: 124, threshLat: -33.9201, threshLon: 150.9866, endLat: -33.9257, endLon: 150.9965 },
    { id: '29R', headingDeg: 304, threshLat: -33.9257, threshLon: 150.9965, endLat: -33.9201, endLon: 150.9866 },
    { id: '11R', headingDeg: 124, threshLat: -33.9216, threshLon: 150.9852, endLat: -33.9268, endLon: 150.9945 },
    { id: '29L', headingDeg: 304, threshLat: -33.9268, threshLon: 150.9945, endLat: -33.9216, endLon: 150.9852 },
  ],
  HLA: [
    { id: '07', headingDeg: 46, threshLat: -25.9483, threshLon: 27.9154, endLat: -25.9299, endLon: 27.9369 },
    { id: '25', headingDeg: 226, threshLat: -25.9299, threshLon: 27.9369, endLat: -25.9483, endLon: 27.9154 },
  ],
});

export function getAirportRunways(iata) {
  if (!iata) return [];
  return AIRPORT_RUNWAYS[String(iata).trim().toUpperCase()] || [];
}

export function getCorridorRunways(iata) {
  if (!iata) return [];
  const code = String(iata).trim().toUpperCase();
  return AIRPORT_RUNWAYS[code] || PEER_CORRIDOR_RUNWAYS[code] || [];
}
