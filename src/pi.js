// المكان الوحيد الذي يُستخدم فيه مفتاح باي السري: طلب إلى خادم باي، ولا يذهب لأي مكان آخر.
// الناتج كلمة واحدة عن الحالة. لا يُعاد المفتاح ولا رد باي، ولا يُكتب شيء في السجل.
export async function piStatus(env) {
  if (!env.PI_API_KEY) return "missing";
  try {
    const res = await fetch("https://api.minepi.com/v2/payments/incomplete_server_payments", {
      headers: { Authorization: "Key " + env.PI_API_KEY },
      redirect: "manual", // ممنوع أن يُحوَّل الطلب، ومعه المفتاح، إلى عنوان آخر
      signal: AbortSignal.timeout(8000)
    });
    if (res.status === 200) return "accepted";
    return res.status === 401 || res.status === 403 ? "rejected" : "unreachable";
  } catch {
    return "unreachable";
  }
}
