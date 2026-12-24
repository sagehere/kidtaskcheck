self.addEventListener("push",event=>event.waitUntil((async()=>{
  const response=await fetch("/api/parent/delivery/summary",{cache:"no-store"});
  if(!response.ok)return;
  const {data}=await response.json();
  if(data)await self.registration.showNotification("家庭待办",{body:data,tag:"family-todo"});
})()));
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/"));
});
