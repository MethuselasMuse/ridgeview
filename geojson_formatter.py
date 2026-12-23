## GeoJSON Formatter
#
# The idea: you click on four corners of an elongated box-like area on a map to get coordinates.
# Stack these in a big ol' array in python as you define them: i.e.:
# c=[-14.685772320617216, -75.11658238044544, -14.686388743218247, -75.11633919279706, -14.683960967876313, -75.10953972480692, -14.682686981178627, -75.1097269272748]
# NOTE: work clockwise or counterclockwise, but no 'bowtie' crossing 
#
# then invoke gjp(c) to print out a GeoJSON feature you can paste into the web applications. 
# 

import json

def reversed_pairs(coords):
    # Convert flat [lat1, lng1, lat2, lng2, ...] into [[lng1, lat1], [lng2, lat2], ...]
    return [[coords[i + 1], coords[i]] for i in range(0, len(coords) - 1, 2)]

def gj(coords):
    # Build the polygon's outer ring in [lng, lat] order
    ring = reversed_pairs(coords)
    
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [ring]
                }
            }
        ]
    }

def gjp(coords):
    # Print formatted GeoJSON
    geojson_dict = gj(coords)
    print(json.dumps(geojson_dict, indent=2))
