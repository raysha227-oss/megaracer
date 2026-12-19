// Auto-generated 1:1 GPS circuit previews from bacinger/f1-circuits GeoJSON
export type CircuitRegion = 'ASIA_PACIFIC' | 'MIDDLE_EAST' | 'EUROPE' | 'AMERICAS';
export type TrackDirection = 'CW' | 'CCW' | 'FIGURE_8';

export interface CircuitPreview2026 {
  round: number;
  id: string;
  name: string;
  country: string;
  region: CircuitRegion;
  lengthKm: number;
  laps: number;
  direction: TrackDirection;
  pitSide: 'left' | 'right';
  pitSpeedLimitKmh: number;
  sky: [string, string, string];
  kerbs: string[];
  lightingLabel: string;
  landmarks: string[];
  svgPath: string;
  pitPath: string;
  startXY: [number, number];
  landmarkPin: [number, number];
}

export const CIRCUITS_2026: CircuitPreview2026[] = [
  {
    "round": 1,
    "id": "melbourne",
    "name": "Albert Park",
    "country": "Australia",
    "region": "ASIA_PACIFIC",
    "lengthKm": 5.278,
    "laps": 58,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 60,
    "sky": [
      "#5D9CEC",
      "#BFD9F7",
      "#F2E9DC"
    ],
    "kerbs": [
      "#1E8449",
      "#FFFFFF",
      "#F4D03F"
    ],
    "lightingLabel": "Late Afternoon Sun",
    "landmarks": [
      "Albert Park Lake",
      "Melbourne Skyline"
    ],
    "svgPath": "M 82.4 81 L 79.3 77.9 L 76.2 74.8 L 73.1 71.7 L 71 68.3 L 71.8 64.1 L 69.7 60.3 L 66.5 57.3 L 63.4 54.2 L 60.6 50.8 L 58 47.3 L 55.8 43.5 L 53.8 39.6 L 57.4 38 L 60.8 36 L 60.7 31.6 L 60.6 27.2 L 63.2 24.1 L 66.8 21.5 L 70.8 19.7 L 74.9 18.1 L 78.7 16 L 82.2 18.2 L 86.5 18.9 L 90.6 20.4 L 93.6 23.5 L 95.1 27.6 L 95.8 32 L 96.2 36.3 L 94.2 40.1 L 92.5 44.1 L 91.7 48.4 L 91.1 52.7 L 91.5 57.1 L 93 61.2 L 95.3 64.9 L 98.5 67.9 L 101.8 70.8 L 106 71.8 L 110.3 72.2 L 113.7 75 L 117 77.8 L 120.2 80.9 L 122.1 84.8 L 123.4 89 L 124.7 93.2 L 125.8 97.4 L 124.3 100.5 L 120.3 102.1 L 116.2 103.7 L 112.2 102.8 L 110.1 99 L 107.8 95.2 L 104.8 95.2 L 101.6 98.2 L 97.8 96.6 L 94.8 93.5 L 91.7 90.4 L 88.6 87.2 L 85.5 84.1 Z",
    "pitPath": "M 98.5 89.9 L 95.4 86.7 L 92.3 83.5 L 89.2 80.4 L 86.0 77.3 L 83.0 74.2 L 79.9 71.1 L 76.8 68.0",
    "startXY": [
      82.4,
      81
    ],
    "landmarkPin": [
      78.7,
      16
    ]
  },
  {
    "round": 2,
    "id": "shanghai",
    "name": "Shanghai Int’l",
    "country": "China",
    "region": "ASIA_PACIFIC",
    "lengthKm": 5.451,
    "laps": 56,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#9AA8B6",
      "#CFD8E0",
      "#E8EDF2"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Overcast Hazy Day",
    "landmarks": [
      "Twin Bridge Towers",
      "Lotus Roof Stands"
    ],
    "svgPath": "M 66.2 95.2 L 58.9 97 L 51.8 95.6 L 48.9 89.1 L 53.2 84 L 56.2 89 L 60.3 92.2 L 62.1 85.2 L 57.6 79.3 L 52.8 73.5 L 47.8 67.9 L 44.1 61.5 L 41.7 54.4 L 39.3 47.3 L 45 48.4 L 49.7 54.2 L 53.4 60.7 L 57.4 67.1 L 63.8 70.7 L 70.9 68.9 L 75.4 63.1 L 79.1 56.6 L 86.1 55.3 L 90.8 61 L 95.8 65.2 L 100.2 59.3 L 96.8 52.7 L 93 46.2 L 89.1 39.8 L 85.1 33.4 L 81.2 27 L 75.8 28.7 L 70.4 24.9 L 72 17.9 L 79 16 L 85.5 19.5 L 89.7 25.7 L 93.8 32 L 97.9 38.2 L 102.1 44.5 L 106.2 50.8 L 110.4 57 L 114.5 63.3 L 118.7 69.5 L 122.8 75.8 L 126.9 82.1 L 131.1 88.3 L 135.3 94.5 L 139.6 100.7 L 137.3 103.4 L 132.2 98.1 L 127.7 92 L 123.3 86 L 117.4 83.1 L 110.1 84.8 L 102.8 86.6 L 95.5 88.3 L 88.2 90 L 80.8 91.7 L 73.5 93.5 Z",
    "pitPath": "M 94.3 83.2 L 87.0 84.9 L 79.6 86.6 L 72.3 88.4 L 64.9 90.2 L 58.7 91.8 L 55.8 92.3 L 53.9 90.7",
    "startXY": [
      66.2,
      95.2
    ],
    "landmarkPin": [
      78.4,
      26
    ]
  },
  {
    "round": 3,
    "id": "suzuka",
    "name": "Suzuka Circuit",
    "country": "Japan",
    "region": "ASIA_PACIFIC",
    "lengthKm": 5.807,
    "laps": 53,
    "direction": "FIGURE_8",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#6FA8DC",
      "#CFE2F3",
      "#EAF2F8"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Crisp Daylight",
    "landmarks": [
      "Overpass Bridge",
      "Ferris Wheel"
    ],
    "svgPath": "M 142.4 62.7 L 147.1 68.3 L 151.7 73.9 L 156.4 79.5 L 161 85.1 L 164 91.5 L 161.5 98.2 L 155.1 97.4 L 151.1 91.3 L 146.8 85.5 L 139.7 84.4 L 136 78.6 L 132.6 72.4 L 125.5 71.3 L 120.2 66.9 L 121.5 59.9 L 121.2 53 L 115 49.4 L 107.9 48.3 L 101.1 50.9 L 95.9 56 L 91.3 61.6 L 84.8 63.9 L 77.7 64.1 L 75.7 57.2 L 74.3 50 L 73.1 42.9 L 74.4 35.8 L 73.7 30.5 L 69.7 36.6 L 65.4 42.4 L 59 45.5 L 51.7 45.6 L 44.7 43.6 L 38.4 40 L 33.7 34.5 L 30.9 27.8 L 27.4 21.5 L 20.3 21.3 L 16 26.3 L 20 32.1 L 25.6 36.7 L 31.7 40.7 L 38.2 44 L 45 46.6 L 51.8 49.1 L 58.7 51.5 L 65.7 53.8 L 72.5 56.1 L 79.4 58.3 L 86.4 56.3 L 92.4 52.3 L 97.8 47.4 L 103.3 42.6 L 109.5 43.3 L 115.7 39.9 L 122.7 41.4 L 128.4 45.9 L 133.1 51.4 L 137.7 57.1 Z",
    "pitPath": "M 120.0 45.8 L 124.4 49.3 L 129.1 54.7 L 133.7 60.4 L 138.4 66.0 L 143.1 71.6 L 147.7 77.2 L 152.4 82.8",
    "startXY": [
      142.4,
      62.7
    ],
    "landmarkPin": [
      73.7,
      30.5
    ]
  },
  {
    "round": 4,
    "id": "miami",
    "name": "Miami Int’l",
    "country": "United States",
    "region": "AMERICAS",
    "lengthKm": 5.412,
    "laps": 57,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#3498DB",
      "#85C1E9",
      "#D6EAF8"
    ],
    "kerbs": [
      "#00A8A8",
      "#FFFFFF",
      "#FF6F3C"
    ],
    "lightingLabel": "Bright Florida Sun",
    "landmarks": [
      "Hard Rock Stadium",
      "Faux Marina"
    ],
    "svgPath": "M 89.4 47 L 97 51.7 L 104.5 56.4 L 109.4 62.3 L 103.4 68.4 L 102.6 77.2 L 95.5 82.2 L 86.8 83.5 L 78.4 80.6 L 70.7 76.1 L 63 71.5 L 55.2 67.3 L 46.9 69.7 L 38.7 71.8 L 31.7 66.5 L 23.1 66.1 L 16.5 71.6 L 18.5 79.4 L 27.3 79.4 L 36 81.2 L 44.8 82.3 L 53.8 82 L 62.7 81.6 L 71.5 82.2 L 79.9 85.1 L 88.4 87.9 L 97.2 89.3 L 106.1 88.7 L 114.6 86.1 L 123 83.1 L 131.4 80 L 139.7 76.6 L 147.6 72.5 L 155.2 67.8 L 150.9 61.8 L 151.9 54.1 L 160.6 53.2 L 163.8 46.1 L 164 38.3 L 157.1 35.4 L 148.2 35.1 L 139.3 34.8 L 130.3 34.5 L 121.4 34.2 L 112.5 33.8 L 103.6 33.5 L 94.6 33.2 L 85.7 32.9 L 76.8 32.5 L 67.9 32.1 L 59 31.7 L 50 31.3 L 41.1 30.9 L 33.8 32.7 L 40.4 38.4 L 48.9 39.2 L 57 35.6 L 65.8 34.7 L 74.2 37.6 L 81.8 42.3 Z",
    "pitPath": "M 56.0 30.5 L 67.0 29.6 L 76.9 33.2 L 84.5 37.9 L 92.1 42.6 L 99.7 47.3 L 107.2 52.0 L 112.6 66.4",
    "startXY": [
      89.4,
      47
    ],
    "landmarkPin": [
      155.2,
      67.8
    ]
  },
  {
    "round": 5,
    "id": "montreal",
    "name": "Gilles Villeneuve",
    "country": "Canada",
    "region": "AMERICAS",
    "lengthKm": 4.361,
    "laps": 70,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#5499C7",
      "#A9CCE3",
      "#EBF5FB"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Bright Summer Sun",
    "landmarks": [
      "Rowing Basin",
      "Wall of Champions"
    ],
    "svgPath": "M 99.8 79.8 L 100.5 83 L 101.2 86.3 L 101.9 89.6 L 102.2 92.9 L 101.9 96.2 L 101.5 99.6 L 103.9 101.5 L 103.1 104 L 99.9 103.5 L 96.8 102.3 L 94 100.3 L 91.5 98.1 L 89.7 95.5 L 89.4 92.5 L 87.3 89.9 L 84.8 87.6 L 82.8 85 L 82.3 81.8 L 82.3 78.4 L 82 75.2 L 78.8 74.9 L 76.8 72.4 L 76.1 69.2 L 75.8 65.8 L 75.6 62.5 L 75.7 59.1 L 76 55.8 L 76.5 52.5 L 77.3 49.3 L 78.1 46 L 80.6 44.3 L 82.4 41.7 L 83.2 38.4 L 84.1 35.2 L 84.7 31.9 L 85.1 28.6 L 85.2 25.2 L 84.7 21.9 L 84.1 18.6 L 84.7 16 L 85.6 19 L 86.3 22.2 L 87.8 25.2 L 89 28.3 L 90.2 31.5 L 91.5 34.6 L 92.6 37.7 L 93.3 41 L 94 44.3 L 94.7 47.6 L 95.3 50.8 L 96 54.1 L 96.7 57.4 L 97.4 60.7 L 98.1 63.9 L 98.8 67.2 L 97.8 69.9 L 98.4 73.2 L 99.1 76.5 Z",
    "pitPath": "M 93.6 67.6 L 92.7 70.7 L 93.3 74.3 L 94.0 77.6 L 94.7 80.9 L 95.4 84.1 L 96.1 87.4 L 96.8 90.4",
    "startXY": [
      99.8,
      79.8
    ],
    "landmarkPin": [
      84.7,
      16
    ]
  },
  {
    "round": 6,
    "id": "monaco",
    "name": "Monaco",
    "country": "Monaco",
    "region": "EUROPE",
    "lengthKm": 3.337,
    "laps": 78,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 60,
    "sky": [
      "#2E86C1",
      "#85C1E9",
      "#FDEBD0"
    ],
    "kerbs": [
      "#D90429",
      "#FFFFFF"
    ],
    "lightingLabel": "Mediterranean Sun",
    "landmarks": [
      "Harbor Yachts",
      "Louis II Tunnel"
    ],
    "svgPath": "M 108.6 77.2 L 111.7 80.7 L 113.7 85.1 L 115.8 89.5 L 117.8 93.8 L 114.7 95.8 L 110.1 95.5 L 108.4 97.3 L 113.1 96.4 L 113.7 100.6 L 111.6 104 L 107.4 101.6 L 103.5 98.8 L 99.7 95.8 L 96.5 92.2 L 94.2 88 L 92.5 83.4 L 92 78.7 L 92 73.8 L 92.4 69 L 93.3 64.3 L 94.7 59.7 L 94.4 55.5 L 96.4 51.5 L 98.1 47 L 99.8 42.5 L 101.4 37.9 L 102 33.4 L 98.9 29.7 L 94.9 27 L 90.5 26.7 L 85.9 26 L 81.3 24.5 L 78.4 21.6 L 73.9 20.4 L 69.1 20.6 L 64.8 22.7 L 62.2 21.1 L 63.8 16.7 L 68.3 16.5 L 73.1 16 L 77.9 16.8 L 82.6 17.8 L 87.2 19.2 L 91.8 20.9 L 96.1 23 L 100.3 25.5 L 103.8 28.8 L 106.2 32 L 104.5 36.5 L 103 41.1 L 102 45.9 L 100.8 50.5 L 99.3 55.1 L 99.1 59.9 L 98.3 64.7 L 96.7 69.3 L 96.6 74 L 99.4 77.7 L 104.1 78.4 Z",
    "pitPath": "M 91.6 68.2 L 91.8 76.1 L 97.9 82.7 L 106.0 83.2 L 105.5 81.4 L 107.0 82.9 L 109.0 87.3 L 111.1 91.7",
    "startXY": [
      108.6,
      77.2
    ],
    "landmarkPin": [
      62.6,
      23.2
    ]
  },
  {
    "round": 7,
    "id": "barcelona",
    "name": "Barcelona",
    "country": "Spain",
    "region": "EUROPE",
    "lengthKm": 4.657,
    "laps": 66,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#4A90E2",
      "#A9CCE3",
      "#F9E79F"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF",
      "#F1C40F"
    ],
    "lightingLabel": "Warm Spanish Sun",
    "landmarks": [
      "Scoreboard Tower",
      "Catalan Hills"
    ],
    "svgPath": "M 110.9 55.3 L 107.8 60.3 L 104.6 65.2 L 101.5 70.1 L 98.4 75.1 L 95.3 80 L 92.1 85 L 89 89.9 L 85.9 94.9 L 82.6 99.7 L 77.4 98.9 L 71.9 99.2 L 67.3 102.7 L 61.7 104 L 56.6 101.5 L 54 96.3 L 54.3 90.5 L 56.5 85.1 L 59.6 80.2 L 62.7 75.2 L 65.9 70.3 L 71 69.1 L 74.1 73.8 L 72.9 79.4 L 69.9 84.4 L 66.7 89.3 L 66.6 94.4 L 72.1 93.2 L 77.4 90.8 L 82.4 87.8 L 86 83.3 L 89.1 78.3 L 86.5 73.8 L 83 69.3 L 80.7 63.9 L 78.4 58.5 L 78.7 52.9 L 83.1 49.2 L 88.3 46.6 L 93.5 43.9 L 98.7 41.3 L 103.9 38.6 L 109.1 36 L 114.3 33.3 L 114.2 28.7 L 108.6 27.5 L 103.6 30.4 L 98.2 31.1 L 96.3 26.1 L 100.3 22 L 104.9 18.2 L 110.1 16 L 115.3 18.3 L 120.2 21.5 L 124.9 24.9 L 126.2 30.5 L 123.5 35.6 L 120.3 40.5 L 117.2 45.5 L 114 50.4 Z",
    "pitPath": "M 119.1 32.8 L 115.9 37.7 L 112.8 42.7 L 109.6 47.6 L 106.5 52.5 L 103.4 57.5 L 100.2 62.4 L 97.1 67.3",
    "startXY": [
      110.9,
      55.3
    ],
    "landmarkPin": [
      115.8,
      31
    ]
  },
  {
    "round": 8,
    "id": "spielberg",
    "name": "Red Bull Ring",
    "country": "Austria",
    "region": "EUROPE",
    "lengthKm": 4.318,
    "laps": 71,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#3B82F6",
      "#93C5FD",
      "#E0F2FE"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF",
      "#FACC15"
    ],
    "lightingLabel": "Crisp Alpine Daylight",
    "landmarks": [
      "Red Bull Statue",
      "Styrian Mountains"
    ],
    "svgPath": "M 113.5 94.9 L 105.7 96.9 L 98 99 L 90.2 101.1 L 82.5 103.2 L 76.1 101.1 L 71.5 94.5 L 66.8 88 L 62.3 81.4 L 58 74.6 L 53.9 67.7 L 50.5 60.4 L 47.1 53.2 L 43.6 45.9 L 39.1 39.3 L 33.8 33.3 L 28.1 27.6 L 22.4 21.9 L 22.6 16.9 L 30.6 16.2 L 38.6 16 L 46.6 16.6 L 54.6 17.8 L 62.4 19.3 L 70.3 20.8 L 78.2 22.2 L 86.2 23.2 L 94.2 23.5 L 102.3 23.8 L 109.3 26.3 L 106.2 33.3 L 100.1 38.4 L 92.5 40.8 L 84.5 40.7 L 76.6 39.4 L 68.6 38.2 L 61.3 40.5 L 58.6 47.8 L 61.7 55.1 L 65.7 62.1 L 70.5 68.3 L 78.1 69.1 L 84 63.9 L 90.1 58.8 L 97.7 56.4 L 105.8 56.2 L 113.8 56.1 L 121.8 55.9 L 129.8 55.7 L 137.9 55.5 L 145.9 55.3 L 153.3 57.6 L 156.7 64.8 L 159 72.5 L 159 79.8 L 152.1 83.8 L 144.5 86.5 L 136.8 88.6 L 129 90.7 L 121.3 92.8 Z",
    "pitPath": "M 143.1 81.5 L 135.4 83.6 L 127.6 85.7 L 119.9 87.8 L 112.2 89.9 L 104.4 91.9 L 96.6 94.0 L 88.8 96.1",
    "startXY": [
      113.5,
      94.9
    ],
    "landmarkPin": [
      19.9,
      18.9
    ]
  },
  {
    "round": 9,
    "id": "silverstone",
    "name": "Silverstone",
    "country": "Great Britain",
    "region": "EUROPE",
    "lengthKm": 5.891,
    "laps": 52,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#8E9EAB",
      "#C9D6DF",
      "#EEF2F3"
    ],
    "kerbs": [
      "#1C1C1C",
      "#FFFFFF"
    ],
    "lightingLabel": "Bright UK Overcast",
    "landmarks": [
      "The Wing Pit Building",
      "Copse Stands"
    ],
    "svgPath": "M 95 16.8 L 100 16.4 L 105 16 L 109.4 18.1 L 111.1 22.8 L 112.3 27.7 L 112.8 32.7 L 113.1 37.7 L 113.4 42.7 L 115.6 47.3 L 114.2 52.1 L 114.2 57 L 116.5 61.3 L 113.8 65.3 L 109.8 68.2 L 107.3 72.6 L 104.9 77 L 102.5 81.5 L 100 85.9 L 97.6 90.3 L 95.2 94.7 L 92.5 99 L 89.5 103 L 84.7 103.6 L 81.7 99.7 L 79.1 95.4 L 75.7 91.7 L 72.4 87.9 L 68.5 88.4 L 64.7 85.6 L 63.5 80.8 L 66.5 76.7 L 69.5 72.7 L 72.6 68.7 L 75.7 64.7 L 78.8 60.8 L 83.4 59.5 L 88.4 60.1 L 93.2 59 L 97.2 55.9 L 101.2 52.8 L 104.1 55.8 L 106.9 58.5 L 108.7 53.8 L 108.2 49 L 104.5 45.6 L 100.8 42.2 L 97 38.8 L 93.3 35.4 L 89.6 32 L 85.8 28.6 L 81.6 26.1 L 78.4 29.1 L 76.8 33.6 L 72.7 32 L 74.2 27.3 L 76.6 22.8 L 80.2 19.4 L 84.9 17.8 L 90 17.3 Z",
    "pitPath": "M 80.4 26.3 L 82.5 24.1 L 85.5 23.0 L 90.5 22.5 L 95.4 22.0 L 100.4 21.6 L 104.1 21.1 L 104.7 20.3",
    "startXY": [
      95,
      16.8
    ],
    "landmarkPin": [
      106.9,
      58.5
    ]
  },
  {
    "round": 10,
    "id": "spa",
    "name": "Spa-Francorchamps",
    "country": "Belgium",
    "region": "EUROPE",
    "lengthKm": 7.004,
    "laps": 44,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#607D8B",
      "#B0BEC5",
      "#ECEFF1"
    ],
    "kerbs": [
      "#D92323",
      "#F4D03F"
    ],
    "lightingLabel": "Moody Ardennes Sky",
    "landmarks": [
      "Eau Rouge Climb",
      "Ardennes Pines"
    ],
    "svgPath": "M 79.1 24.8 L 76.6 20.5 L 74.2 16.1 L 78.4 17.1 L 82.8 19.5 L 86.7 22.6 L 90 26.4 L 93.2 30.2 L 96.7 33.7 L 100.1 37.3 L 101.3 42.1 L 104 46.3 L 106.7 50.5 L 108.7 55.1 L 110.1 59.9 L 111.5 64.7 L 112.9 69.5 L 114.3 74.3 L 115.7 79.1 L 117.1 84 L 115.7 88.1 L 115.6 92.8 L 114.1 97 L 110 99.9 L 105.8 102.7 L 101.5 103.1 L 103.5 99.2 L 107.5 96.3 L 106.4 91.5 L 105 86.7 L 104.1 81.8 L 103.2 76.9 L 100.3 73.1 L 95.4 72.9 L 91.4 75.7 L 89.4 80.3 L 87.5 84.9 L 85.5 89.5 L 81.2 90.7 L 76.6 90.1 L 73.6 94.2 L 70.9 98.3 L 66.5 97.2 L 62.9 93.9 L 63.3 89 L 65.7 84.7 L 69.2 81 L 73.1 78 L 77.6 75.7 L 81.9 73.2 L 85 69.3 L 87.2 64.8 L 88.5 60 L 86.8 55.3 L 85.1 50.7 L 84 45.8 L 83.6 40.8 L 85.6 37.7 L 84.1 33.5 L 81.6 29.2 Z",
    "pitPath": "M 88.8 40.5 L 90.8 37.1 L 88.6 30.9 L 86.1 26.6 L 83.6 22.2 L 81.1 17.9 L 74.6 21.3 L 76.2 21.8",
    "startXY": [
      79.1,
      24.8
    ],
    "landmarkPin": [
      101.5,
      103.1
    ]
  },
  {
    "round": 11,
    "id": "budapest",
    "name": "Hungaroring",
    "country": "Hungary",
    "region": "EUROPE",
    "lengthKm": 4.381,
    "laps": 70,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#4A90E2",
      "#A9CCE3",
      "#FCF3CF"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF",
      "#1E8449"
    ],
    "lightingLabel": "Hot Summer Sun",
    "landmarks": [
      "Natural Bowl",
      "Red/White Paddock"
    ],
    "svgPath": "M 70.3 82.3 L 66.1 79 L 62 75.7 L 57.8 72.4 L 53.6 69.1 L 50.9 65.1 L 55.9 64.1 L 61.1 64.9 L 65.9 67.1 L 70.1 70.4 L 74.3 73.6 L 78.5 76.9 L 83.3 76.7 L 83.7 71.8 L 81 67.2 L 80.8 62.2 L 83.1 57.5 L 85.5 52.7 L 87.9 48 L 90.3 43.2 L 92.8 38.5 L 96.1 34.4 L 95.3 29.2 L 93.9 24.1 L 93.3 18.9 L 97.2 16 L 102 18.1 L 106 21.6 L 109.6 25.5 L 112.5 29.7 L 111.7 34.4 L 113 39.6 L 115.5 44 L 120.8 44.9 L 124.5 48 L 124 53.3 L 123.2 58.6 L 124.6 63.6 L 127.4 68.1 L 129.1 73 L 126.2 77.3 L 122.7 81.3 L 119.2 85.3 L 115.7 89.3 L 112.2 93.3 L 108 94.5 L 104.5 90.6 L 100.6 86.9 L 96 84.9 L 94.3 89.3 L 98.3 92.7 L 102.4 96.1 L 103.9 100.8 L 100.1 104 L 95.3 102.1 L 91.2 98.8 L 87 95.5 L 82.8 92.2 L 78.6 88.9 L 74.5 85.6 Z",
    "pitPath": "M 90.2 91.4 L 86.0 88.1 L 81.8 84.8 L 77.7 81.5 L 73.5 78.2 L 69.3 74.9 L 65.2 71.6 L 61.0 68.3",
    "startXY": [
      70.3,
      82.3
    ],
    "landmarkPin": [
      110.3,
      95.2
    ]
  },
  {
    "round": 12,
    "id": "zandvoort",
    "name": "Zandvoort",
    "country": "Netherlands",
    "region": "EUROPE",
    "lengthKm": 4.259,
    "laps": 72,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#6FA8DC",
      "#BFD9F7",
      "#F2EFE9"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Breezy Coastal Day",
    "landmarks": [
      "Sand Dunes",
      "Banked Luyendyk"
    ],
    "svgPath": "M 50.6 56.2 L 53.6 49.2 L 56.5 42.2 L 59.4 35.2 L 62.3 28.2 L 65.3 21.3 L 70 16 L 74.7 20.7 L 71.9 27.7 L 69.2 34.7 L 68.1 42.2 L 66.2 49 L 59.3 52.1 L 56.5 57.8 L 63.3 58.8 L 70.5 56.5 L 77.9 55.5 L 85.5 56.1 L 92.8 57.8 L 100.3 57.1 L 107 53.7 L 113.8 50.4 L 121.3 49.7 L 128.8 50.2 L 136.2 51.6 L 141.3 56.9 L 141.5 64.4 L 137.6 70.8 L 133.3 77 L 130 83.8 L 124.7 88.1 L 117.2 87.1 L 110.5 83.7 L 107.2 77.7 L 113.4 74 L 120.8 72.5 L 127.4 69 L 126 62.3 L 118.7 60.7 L 111.1 60.4 L 103.6 60.9 L 96.1 62.1 L 88.8 64 L 81.7 66.5 L 74.8 69.7 L 68.6 69.9 L 62.6 68.3 L 62 75.4 L 63.3 82.9 L 64.6 90.3 L 65.8 97.8 L 61.8 103.6 L 54.2 104 L 46.8 102.9 L 40.8 98.5 L 38 91.6 L 39 84.1 L 41.9 77.2 L 44.8 70.2 L 47.7 63.2 Z",
    "pitPath": "M 43.8 86.1 L 46.7 79.2 L 49.6 72.2 L 52.5 65.2 L 55.4 58.2 L 58.4 51.2 L 61.3 44.2 L 64.2 37.2",
    "startXY": [
      50.6,
      56.2
    ],
    "landmarkPin": [
      71.5,
      71.5
    ]
  },
  {
    "round": 13,
    "id": "monza",
    "name": "Monza",
    "country": "Italy",
    "region": "EUROPE",
    "lengthKm": 5.793,
    "laps": 53,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#4A90E2",
      "#A9CCE3",
      "#FDEBD0"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF",
      "#1E8449"
    ],
    "lightingLabel": "Golden Italian Sun",
    "landmarks": [
      "Old Oval Banking",
      "Royal Park Canopy"
    ],
    "svgPath": "M 66 71.9 L 66.3 68 L 66.7 64 L 67 60.1 L 67.3 56.2 L 67.7 52.3 L 68 48.4 L 70 45.9 L 69 42.1 L 68.8 38.2 L 69.1 34.3 L 70.1 30.5 L 72.2 27.2 L 75.2 24.7 L 78.8 23.2 L 82.6 22.4 L 86.5 22.1 L 90.4 21.8 L 94.4 21.6 L 98.3 21.2 L 101.1 19.2 L 104.9 18 L 108.6 16.8 L 112.4 16 L 114.8 18.7 L 115.1 22.7 L 115.5 26.6 L 114.5 29.9 L 111 31.8 L 107.6 33.7 L 104.2 35.6 L 100.8 37.7 L 97.8 40.2 L 94.8 42.7 L 91.9 45.3 L 89 47.9 L 86 50.5 L 83 53.1 L 80.8 56.1 L 80.3 59.8 L 78 62.9 L 77.5 66.8 L 77.1 70.7 L 76.6 74.6 L 76.2 78.5 L 75.8 82.4 L 75.4 86.3 L 75 90.2 L 74.6 94.1 L 74.2 98 L 73.7 101.9 L 70.7 104 L 67.1 102.5 L 65.1 99.2 L 64.4 95.3 L 64.4 91.4 L 64.3 87.5 L 64.7 83.6 L 65.1 79.7 L 65.5 75.8 Z",
    "pitPath": "M 69.5 87.9 L 69.9 84.1 L 70.3 80.2 L 70.7 76.4 L 71.2 72.3 L 71.5 68.5 L 71.9 64.4 L 72.2 60.5",
    "startXY": [
      66,
      71.9
    ],
    "landmarkPin": [
      98.3,
      21.2
    ]
  },
  {
    "round": 14,
    "id": "madrid",
    "name": "Madring Madrid",
    "country": "Spain",
    "region": "EUROPE",
    "lengthKm": 5.474,
    "laps": 57,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#3B82F6",
      "#93C5FD",
      "#FEF3C7"
    ],
    "kerbs": [
      "#D92323",
      "#FACC15",
      "#FFFFFF"
    ],
    "lightingLabel": "Warm Madrid Daylight",
    "landmarks": [
      "La Monumental",
      "IFEMA Pavilions"
    ],
    "svgPath": "M 97.4 99.2 L 93 99.9 L 88.7 100.7 L 86.5 103.6 L 82.2 103.8 L 78.9 101.1 L 76.6 97.3 L 74.2 93.6 L 71.9 89.9 L 69.5 86.2 L 67.4 82.3 L 66 78.2 L 65.4 73.9 L 65.8 69.5 L 67.4 65.4 L 67.7 61.8 L 66.6 57.6 L 64.6 53.8 L 63.5 49.5 L 64.1 46.2 L 63.4 42.2 L 62.5 38 L 62.6 33.6 L 65.4 30.4 L 66.4 26.5 L 64.7 22.4 L 65.1 18.2 L 68.7 16 L 72.8 17.1 L 75.1 20.6 L 74.6 24.9 L 72.3 28.6 L 69.6 32.1 L 67 35.6 L 65.7 39.4 L 69.2 42.1 L 72.3 45.2 L 72.5 49.5 L 73.3 53.8 L 76.4 56.7 L 80.8 57.2 L 85.1 56.8 L 88.5 57.4 L 90.8 61.2 L 93.1 64.9 L 97.3 65.2 L 101.6 65.4 L 104.5 68.5 L 105.3 72.8 L 106 77.1 L 106.8 81.4 L 110.2 81.3 L 114.5 81 L 115.8 85.2 L 116.8 89.5 L 117.5 93.8 L 114.7 96.2 L 110.4 96.9 L 106 97.7 L 101.7 98.4 Z",
    "pitPath": "M 113.8 91.1 L 109.5 91.8 L 105.1 92.6 L 100.8 93.3 L 96.5 94.1 L 92.1 94.8 L 84.4 97.7 L 85.7 98.5",
    "startXY": [
      97.4,
      99.2
    ],
    "landmarkPin": [
      62.5,
      47.6
    ]
  },
  {
    "round": 15,
    "id": "baku",
    "name": "Baku City",
    "country": "Azerbaijan",
    "region": "MIDDLE_EAST",
    "lengthKm": 6.003,
    "laps": 51,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#3498DB",
      "#85C1E9",
      "#F5CBA7"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Crisp Late Afternoon",
    "landmarks": [
      "Castle Wall",
      "Flame Towers"
    ],
    "svgPath": "M 141.1 38.1 L 146.5 35.8 L 150.8 32.6 L 148.4 27.2 L 145.9 21.8 L 143.6 16.5 L 138.4 17.1 L 133 19.3 L 127.5 21.4 L 122 23.6 L 116.6 26 L 111.2 28.4 L 105.9 30.8 L 100.5 33.2 L 95.8 36.2 L 97.7 41.7 L 100 47.1 L 96.1 50.3 L 90.7 52.6 L 85.7 55.7 L 83.9 60.4 L 80 64.4 L 75.3 68 L 70.7 71.5 L 65.9 74.8 L 63.4 69.8 L 61.5 64.2 L 56 63.1 L 52.7 59.6 L 47.2 61.7 L 41.8 64.1 L 36.6 66.9 L 32.3 70.7 L 30.6 76.3 L 29.2 82 L 29.6 87.9 L 29.9 93.8 L 33.8 97.4 L 39 100.1 L 44.3 102.7 L 49.3 103.5 L 52.2 98.3 L 55.2 93.3 L 59.5 89.3 L 63.9 85.4 L 65.9 80 L 67.7 74.6 L 72.4 71 L 77 67.4 L 81.7 63.9 L 86.9 61.1 L 92.3 58.8 L 97.7 56.5 L 103.2 54.2 L 108.6 51.9 L 114 49.6 L 119.4 47.2 L 124.8 45 L 130.2 42.7 L 135.7 40.4 Z",
    "pitPath": "M 117.4 42.4 L 122.8 40.2 L 128.2 37.9 L 133.7 35.6 L 139.1 33.3 L 144.5 31.0 L 146.0 34.6 L 143.7 29.4",
    "startXY": [
      141.1,
      38.1
    ],
    "landmarkPin": [
      65.9,
      74.8
    ]
  },
  {
    "round": 16,
    "id": "sepang",
    "name": "Sepang (Bahrain GP)",
    "country": "Malaysia",
    "region": "ASIA_PACIFIC",
    "lengthKm": 5.543,
    "laps": 56,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#5DADE2",
      "#AED6F1",
      "#EAFAF1"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Tropical Daylight",
    "landmarks": [
      "Hibiscus Grandstand",
      "Twin Straights"
    ],
    "svgPath": "M 67.9 63.7 L 59.3 64.4 L 50.7 65.1 L 42.1 65.8 L 36.2 61.9 L 43.3 60.4 L 44.3 54.8 L 41.1 47.1 L 42.1 38.5 L 47 31.6 L 54.8 28.1 L 63 25.4 L 71.1 22.4 L 79 19.1 L 87 16 L 89.5 23.8 L 91.2 32.2 L 93.6 40.5 L 100 46 L 108.4 45.3 L 114.8 39.7 L 123.2 39.1 L 129.4 44.9 L 135.1 51.4 L 140.8 57.8 L 143.8 64.9 L 139.6 72.2 L 131 72.8 L 122.4 73.3 L 113.8 74.2 L 105.3 75.2 L 96.8 76.6 L 100.4 82 L 105.4 88.6 L 104.2 97.1 L 99.4 104 L 92.1 100.3 L 85.4 94.8 L 78.7 89.3 L 71 87 L 63.3 90.8 L 54.8 91.1 L 47.9 86.4 L 49.6 79.8 L 58.1 78.3 L 66.5 76.7 L 75 75.2 L 83.5 73.6 L 92 72.1 L 100.5 70.5 L 109 69 L 117.5 67.4 L 126 65.9 L 128 59.9 L 119.5 59.8 L 110.9 60.4 L 102.3 61.1 L 93.7 61.7 L 85.1 62.4 L 76.5 63 Z",
    "pitPath": "M 101.9 55.9 L 93.3 56.5 L 84.7 57.2 L 76.1 57.8 L 67.5 58.5 L 58.9 59.2 L 50.3 59.9 L 42.4 60.6",
    "startXY": [
      67.9,
      63.7
    ],
    "landmarkPin": [
      96.8,
      76.6
    ]
  },
  {
    "round": 17,
    "id": "singapore",
    "name": "Marina Bay",
    "country": "Singapore",
    "region": "ASIA_PACIFIC",
    "lengthKm": 4.94,
    "laps": 62,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#0B101D",
      "#162238",
      "#24344D"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Floodlit Night",
    "landmarks": [
      "Marina Bay Sands",
      "Singapore Flyer"
    ],
    "svgPath": "M 156 49.6 L 157 57.5 L 158.1 65.3 L 159 73.2 L 155.1 80 L 148.1 81.8 L 140.2 81.3 L 132.3 80.5 L 125.1 78 L 121.5 72.7 L 113.6 72.3 L 105.7 71.9 L 97.7 71.5 L 89.8 71.1 L 81.9 70.6 L 74.5 68.2 L 68.5 63 L 62.5 57.8 L 56.1 57.7 L 53.9 65.3 L 52.3 73 L 50.8 80.8 L 49.3 88.6 L 47.7 96.4 L 45.8 104 L 40.2 100.5 L 34.4 95.2 L 29.8 89 L 27.6 83.2 L 21.4 78.4 L 23 71.2 L 26.9 64.2 L 30.7 57.3 L 34.6 50.4 L 38.5 43.5 L 44.8 41.5 L 50.6 46.8 L 56.2 52.4 L 60.4 46.2 L 64.3 39.3 L 69.7 36 L 76.6 39.9 L 83.4 43.9 L 90.3 47.8 L 97.4 51.4 L 105.1 52.7 L 113.1 53.2 L 121 53.7 L 128.9 54.1 L 136.8 54.6 L 142.6 50.1 L 141.9 42.2 L 139.5 34.7 L 136.8 27.2 L 137.2 19.3 L 142.5 17.3 L 149.1 21 L 153.2 26 L 153.9 33.9 L 154.9 41.7 Z",
    "pitPath": "M 150.6 16.0 L 158.4 25.6 L 159.1 33.3 L 160.0 41.0 L 161.2 48.9 L 162.2 56.8 L 163.3 64.6 L 163.7 75.5",
    "startXY": [
      156,
      49.6
    ],
    "landmarkPin": [
      56.2,
      52.4
    ]
  },
  {
    "round": 18,
    "id": "austin",
    "name": "COTA Austin",
    "country": "United States",
    "region": "AMERICAS",
    "lengthKm": 5.513,
    "laps": 56,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#3B82F6",
      "#93C5FD",
      "#FEF9C3"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF",
      "#1D4ED8"
    ],
    "lightingLabel": "Bright Texas Sun",
    "landmarks": [
      "Observation Tower",
      "Blind T1 Climb"
    ],
    "svgPath": "M 45.3 86.7 L 51.2 91.4 L 57 96 L 63.1 100.3 L 67.7 99.8 L 65.3 92.7 L 63.6 85.5 L 66.8 79 L 73.2 75.1 L 79.5 71.1 L 83.3 64.9 L 89.2 60.7 L 92.1 54.3 L 96.3 48.4 L 103.4 47.3 L 110.1 50.4 L 116.5 48 L 121.9 43 L 127.7 46.6 L 134.9 45.9 L 142.1 44.3 L 147.7 39.8 L 152.5 34.1 L 157.3 28.3 L 162 22.5 L 161.6 17.9 L 154.5 20.1 L 147.4 22.4 L 140.2 24.4 L 133 26.3 L 125.7 28 L 118.4 29.5 L 111.1 31 L 103.7 32.2 L 96.4 33.3 L 88.9 34.1 L 81.5 34.9 L 74.1 35.8 L 69.8 38.5 L 74.3 44.5 L 78.4 50.7 L 72.5 52.8 L 68.4 47.2 L 62.4 43.4 L 61.9 48.2 L 65.7 54.6 L 67.5 61.6 L 63.6 67.5 L 56.6 69.8 L 49.6 67.6 L 45 61.7 L 40.5 55.8 L 34.4 53.5 L 27.5 56.4 L 20.7 59.4 L 16 63.7 L 21.8 68.4 L 27.6 73 L 33.5 77.6 L 39.4 82.2 Z",
    "pitPath": "M 25.1 64.3 L 30.8 68.9 L 36.7 73.5 L 42.6 78.1 L 48.5 82.6 L 54.4 87.3 L 60.1 91.8 L 65.6 95.8",
    "startXY": [
      45.3,
      86.7
    ],
    "landmarkPin": [
      164,
      19.4
    ]
  },
  {
    "round": 19,
    "id": "mexico",
    "name": "Mexico City",
    "country": "Mexico",
    "region": "AMERICAS",
    "lengthKm": 4.304,
    "laps": 71,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#2E86C1",
      "#85C1E9",
      "#EBF5FB"
    ],
    "kerbs": [
      "#1E8449",
      "#FFFFFF",
      "#D92323"
    ],
    "lightingLabel": "High-Altitude Sun",
    "landmarks": [
      "Foro Sol Stadium",
      "1.2km Straight"
    ],
    "svgPath": "M 50.9 17.7 L 57 18.6 L 63 19.4 L 69.1 20.2 L 75.2 21.1 L 81.2 21.9 L 87.3 22.7 L 93.4 23.4 L 99.5 24 L 105.6 24.6 L 111.7 25.5 L 117.7 26.3 L 123.8 27.2 L 129.9 28.1 L 135.9 29 L 142 29.9 L 148 31.1 L 148.3 36.8 L 151.6 40.9 L 151.1 46.9 L 149 52.6 L 146 58 L 142.9 63.3 L 139.8 68.5 L 136.6 73.8 L 133.3 78.9 L 130 84.1 L 126.7 89.2 L 124.8 94.6 L 128.8 98.4 L 123.9 102.1 L 118.7 104 L 118.4 98.3 L 119.1 92.2 L 119.9 86.1 L 120.7 80.1 L 119.4 74.6 L 114.4 71.2 L 111.5 65.8 L 106.3 62.9 L 100.3 62 L 94.4 60.5 L 92 55 L 87.6 51.1 L 82.1 48.2 L 76.5 45.9 L 70.5 44.8 L 64.4 43.9 L 58.3 43.1 L 52.3 42.2 L 46.2 41.3 L 44.4 36.1 L 43.9 30 L 41.2 26.2 L 36.3 28.2 L 30.3 27.1 L 29.2 22.4 L 33 17.6 L 38.8 16 L 44.8 16.8 Z",
    "pitPath": "M 33.6 25.1 L 35.2 22.3 L 38.1 21.2 L 44.0 21.9 L 50.2 22.9 L 56.3 23.8 L 62.3 24.6 L 68.4 25.4",
    "startXY": [
      50.9,
      17.7
    ],
    "landmarkPin": [
      128.8,
      98.4
    ]
  },
  {
    "round": 20,
    "id": "interlagos",
    "name": "Interlagos",
    "country": "Brazil",
    "region": "AMERICAS",
    "lengthKm": 4.309,
    "laps": 71,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#3B82F6",
      "#93C5FD",
      "#E2E8F0"
    ],
    "kerbs": [
      "#1E8449",
      "#FACC15",
      "#FFFFFF"
    ],
    "lightingLabel": "Tropical Daylight",
    "landmarks": [
      "Senna S Drop",
      "São Paulo Skyline"
    ],
    "svgPath": "M 67.4 79.2 L 68.9 85 L 70.5 90.8 L 72 96.7 L 74 102.3 L 79.1 103 L 83.8 99.8 L 89.2 102.4 L 95.2 102.6 L 100.5 100 L 104 95.1 L 105.9 89.4 L 107.5 83.6 L 109 77.7 L 110.5 71.9 L 111.9 66 L 113.5 60.2 L 115 54.4 L 116.6 48.5 L 118 42.7 L 113.9 39 L 108 37.9 L 102.2 39 L 97.7 42.9 L 94 47.7 L 90.5 52.6 L 87 57.5 L 83.4 62.3 L 79 66.3 L 73.1 65.7 L 68.9 61.8 L 67.6 55.9 L 67.4 49.9 L 72.6 50.5 L 78 50.4 L 77.8 44.9 L 73.6 40.6 L 71 35.3 L 71.3 29.6 L 76 32.4 L 80.1 36.8 L 85.8 38.4 L 91.2 36 L 94.6 31 L 97.7 25.9 L 100.1 20.5 L 95 17.6 L 89.3 16 L 83.3 17 L 77.6 19 L 72.4 21.9 L 68.4 26.3 L 66.4 32 L 65.1 37.9 L 63.8 43.8 L 62.4 49.6 L 62.1 55.6 L 63.1 61.6 L 64.6 67.4 L 66 73.3 Z",
    "pitPath": "M 67.3 54.9 L 68.1 60.3 L 69.7 66.2 L 71.0 72.1 L 72.4 77.9 L 73.9 83.7 L 75.5 89.5 L 77.0 95.4",
    "startXY": [
      67.4,
      79.2
    ],
    "landmarkPin": [
      71.3,
      29.6
    ]
  },
  {
    "round": 21,
    "id": "lasvegas",
    "name": "Las Vegas Strip",
    "country": "United States",
    "region": "AMERICAS",
    "lengthKm": 6.201,
    "laps": 50,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#070A12",
      "#101726",
      "#1E293B"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Desert Night",
    "landmarks": [
      "The Sphere",
      "Las Vegas Strip"
    ],
    "svgPath": "M 112.2 94.1 L 115.3 90.6 L 113.1 87.7 L 109 89.7 L 104.9 91.3 L 101.3 88.5 L 100.7 83.9 L 100.7 79.2 L 100.7 74.6 L 100.6 69.9 L 100.6 65.2 L 100.6 60.5 L 100.5 55.8 L 100.5 51.2 L 101.9 47.5 L 106.6 47.6 L 111.3 47.7 L 115 45.2 L 116.6 40.9 L 114.1 37.8 L 116 33.6 L 112.2 31.9 L 107.5 31.8 L 102.8 31.7 L 98.2 31.3 L 93.8 29.9 L 91.2 26 L 89.4 21.8 L 86.5 18.2 L 82.2 16.5 L 78.2 16.9 L 76.1 21.1 L 73.9 25.3 L 71.6 29.4 L 69.4 33.5 L 67.7 37.8 L 66.3 42.3 L 65.2 46.8 L 64.5 51.5 L 64.2 56.1 L 64.2 60.8 L 64.2 65.5 L 64.3 70.2 L 64.1 74.9 L 63.9 79.5 L 63.7 84.2 L 63.6 88.9 L 63.6 93.6 L 63.5 98.2 L 65.3 101.4 L 69.2 103.8 L 73.9 104 L 78.6 104 L 83.2 103.9 L 87.9 103.9 L 92.6 103.9 L 97.3 103.9 L 101.9 103.2 L 106 101.1 L 109.1 97.6 Z",
    "pitPath": "M 96.6 98.7 L 100.6 98.2 L 102.1 97.6 L 105.2 94.1 L 108.3 90.6 L 110.1 90.8 L 114.4 92.7 L 112.3 93.7",
    "startXY": [
      112.2,
      94.1
    ],
    "landmarkPin": [
      116,
      33.6
    ]
  },
  {
    "round": 22,
    "id": "lusail",
    "name": "Lusail Qatar",
    "country": "Qatar",
    "region": "MIDDLE_EAST",
    "lengthKm": 5.419,
    "laps": 57,
    "direction": "CW",
    "pitSide": "right",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#0B0F19",
      "#172033",
      "#26324A"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Floodlit Desert Night",
    "landmarks": [
      "Arched Pit Building",
      "Light Towers"
    ],
    "svgPath": "M 65.5 69.3 L 62.9 64.5 L 60.3 59.8 L 57.7 55 L 55.1 50.3 L 52.5 45.5 L 54.5 41 L 59.5 42.2 L 64.1 45 L 69.1 46.6 L 71.8 42.5 L 71.7 37.1 L 72.7 31.9 L 76.4 27.9 L 80 23.9 L 83.7 19.9 L 87.5 16.1 L 92.3 17.5 L 95.8 21.5 L 93.9 26.2 L 90.2 30.2 L 86.5 34.2 L 89 37.1 L 94 35.1 L 99.1 33.1 L 104.1 31.1 L 108.8 32.6 L 107.8 37.4 L 104.2 41.4 L 102.2 46.4 L 99.6 50.8 L 94.3 52.2 L 89.3 54 L 90.6 58.7 L 94.8 62 L 99.8 64.1 L 105.2 64.6 L 110.6 64 L 116 63.5 L 121.3 63.4 L 125 67.1 L 127.5 71.9 L 125.9 76.9 L 123 81.5 L 118.6 83.9 L 113.3 82.8 L 108 81.7 L 102.7 81 L 99.2 84.9 L 96.8 89.7 L 94.3 94.6 L 91.8 99.4 L 88.7 103.7 L 83.9 102.4 L 81.3 97.7 L 78.7 93 L 76 88.2 L 73.4 83.5 L 70.8 78.7 L 68.2 74 Z",
    "pitPath": "M 80.5 85.7 L 77.9 81.0 L 75.3 76.2 L 72.7 71.5 L 70.1 66.8 L 67.5 62.0 L 64.9 57.3 L 62.3 52.5",
    "startXY": [
      65.5,
      69.3
    ],
    "landmarkPin": [
      86.5,
      36.7
    ]
  },
  {
    "round": 23,
    "id": "abudhabi",
    "name": "Yas Marina",
    "country": "UAE",
    "region": "MIDDLE_EAST",
    "lengthKm": 5.281,
    "laps": 58,
    "direction": "CCW",
    "pitSide": "left",
    "pitSpeedLimitKmh": 80,
    "sky": [
      "#1E293B",
      "#7C3AED",
      "#F59E0B"
    ],
    "kerbs": [
      "#D92323",
      "#FFFFFF"
    ],
    "lightingLabel": "Golden Twilight",
    "landmarks": [
      "W Hotel Bridge",
      "Marina Yachts"
    ],
    "svgPath": "M 89.5 65.3 L 94 64.7 L 98.5 64.1 L 102.8 63.1 L 102.7 58.8 L 101.7 54.4 L 99.9 50.4 L 95.6 48.9 L 92.1 46.2 L 91 41.9 L 92.2 37.6 L 92.8 33.1 L 92.3 28.6 L 91.8 24.1 L 91.2 19.6 L 89.2 16 L 86.7 19.2 L 85.6 23.6 L 84.1 27.9 L 82.7 32.2 L 81.2 36.5 L 79.8 40.7 L 78.3 45 L 76.9 49.3 L 75.4 53.6 L 74.1 57.9 L 72.8 62.3 L 71.5 66.6 L 70 70.9 L 70.7 73.9 L 73.4 76.3 L 74.7 80.6 L 77.1 84.4 L 80.4 87.6 L 83.9 90.4 L 87.5 93.2 L 91 96 L 94.8 98.4 L 98.9 100.5 L 103 102.4 L 107.1 104 L 110.6 101.6 L 109.7 97.4 L 105.6 95.9 L 101.1 95.6 L 96.6 95.1 L 92.7 92.9 L 89.8 89.8 L 88.8 85.3 L 92.6 83.9 L 94.9 80.8 L 93.5 77 L 89 77.1 L 84.5 77.8 L 80 78 L 77.3 74.7 L 75 70.8 L 76.1 67.2 L 80.6 66.6 L 85 65.9 Z",
    "pitPath": "M 69.9 71.6 L 75.3 62.1 L 79.9 61.5 L 84.3 60.8 L 88.8 60.1 L 93.3 59.5 L 97.8 58.9 L 97.7 62.0",
    "startXY": [
      89.5,
      65.3
    ],
    "landmarkPin": [
      69.3,
      73
    ]
  }
];
