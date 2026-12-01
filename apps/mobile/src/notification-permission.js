export const NOTIFICATIONS_DENIED = "NOTIFICATIONS_DENIED";

export const notificationsOn = (preference, granted) => !!preference && granted !== false;
