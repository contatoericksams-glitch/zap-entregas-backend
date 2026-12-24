"use strict";
const endpoint="https://routes.googleapis.com/directions/v2:computeRoutes";
const idPattern=/^[-\w]{6,160}$/;
function googleWaypoint(point) {
  if(typeof point?.placeId==="string"&&idPattern.test(point.placeId))
    return {placeId:point.placeId};
  // Coordinates are eligible only when sourced from the passenger's location
  // or independently validated local data, never copied from Google results.
  if(["passenger","independent"].includes(point?.source)&&Number.isFinite(point.lat)&&Number.isFinite(point.lng)&&
    point.lat>=-25.1&&point.lat<=-24.3&&point.lng>=-54.5&&point.lng<=-53.25)
    return {location:{latLng:{latitude:point.lat,longitude:point.lng}}};
  throw Error("invalid_google_waypoint");
}
function routeApiKey(env){return env.NAVE_GOOGLE_ROUTES_API_KEY||env.NAVE_GOOGLE_PLACES_API_KEY||"";}
function googleRouteConfigured(env=process.env){
  return env.NAVE_GOOGLE_ROUTES_LOOKUP==="true"&&Boolean(routeApiKey(env));
}
function googleNavigationLink(point) {
  const waypoint=googleWaypoint(point);
  const params=new URLSearchParams({api:"1",travelmode:"driving",dir_action:"navigate"});
  if(waypoint.placeId){params.set("destination","Local escolhido");params.set("destination_place_id",waypoint.placeId);}
  else params.set("destination",point.lat+","+point.lng);
  return "https://www.google.com/maps/dir/?"+params.toString();
}
function createGoogleRouteClient({env=process.env,fetcher=globalThis.fetch,timeoutMs=4500,logger=console}={}){
  if(!googleRouteConfigured(env))return null;
  return async (pickup,destination)=>{
    const origin=googleWaypoint(pickup),target=googleWaypoint(destination);
    const response=await fetcher(endpoint,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(timeoutMs),
      headers:{"X-Goog-Api-Key":routeApiKey(env),"X-Goog-FieldMask":"routes.distanceMeters,routes.duration","Content-Type":"application/json"},
      body:JSON.stringify({origin,destination:target,travelMode:"DRIVE",routingPreference:"TRAFFIC_UNAWARE",computeAlternativeRoutes:false,languageCode:"pt-BR",units:"METRIC"})
    });
    logger.info?.("NAVE Google Routes status "+([200,400,401,403,429,500,503].includes(response.status)?response.status:"other"));
    if(!response.ok)throw Error("google_route_unavailable");
    const result=await response.json();
    const route=result.routes?.[0];
    const match=typeof route?.duration==="string"&&route.duration.match(/^(\d+)(?:\.\d+)?s$/);
    const duration=match?Math.ceil(Number(route.duration.slice(0,-1))):NaN;
    const distance=route?.distanceMeters;
    if(result.routes?.length!==1||!Number.isInteger(distance)||distance<100||distance>35000||!Number.isFinite(duration)||duration<15||duration>86400)throw Error("invalid_google_route");
    return {distance,duration,source:"Google Maps"};
  };
}
module.exports={googleRouteConfigured,googleWaypoint,googleNavigationLink,createGoogleRouteClient};
