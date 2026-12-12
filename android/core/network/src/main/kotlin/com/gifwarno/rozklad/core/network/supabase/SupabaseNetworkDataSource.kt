package com.gifwarno.rozklad.core.network.supabase

import com.gifwarno.rozklad.core.network.BuildConfig
import com.gifwarno.rozklad.core.network.LeakedPasswordException
import com.gifwarno.rozklad.core.network.LeakedPasswords
import com.gifwarno.rozklad.core.network.RozkladNetworkDataSource
import com.gifwarno.rozklad.core.network.model.NetworkAlert
import com.gifwarno.rozklad.core.network.model.NetworkAlertLocation
import com.gifwarno.rozklad.core.network.model.NetworkAlertState
import com.gifwarno.rozklad.core.network.model.NetworkAuthState
import com.gifwarno.rozklad.core.network.model.NetworkChallenge
import com.gifwarno.rozklad.core.network.model.NetworkFact
import com.gifwarno.rozklad.core.network.model.NetworkFamily
import com.gifwarno.rozklad.core.network.model.NetworkGrade
import com.gifwarno.rozklad.core.network.model.NetworkHomework
import com.gifwarno.rozklad.core.network.model.NetworkLedger
import com.gifwarno.rozklad.core.network.model.NetworkMember
import com.gifwarno.rozklad.core.network.model.NetworkMembership
import com.gifwarno.rozklad.core.network.model.NetworkQuizAnswer
import com.gifwarno.rozklad.core.network.model.NetworkQuizQuestion
import com.gifwarno.rozklad.core.network.model.NetworkQuizToday
import com.gifwarno.rozklad.core.network.model.NetworkSnapshot
import com.gifwarno.rozklad.core.network.model.NetworkTimetable
import com.gifwarno.rozklad.core.network.model.NetworkUser
import com.gifwarno.rozklad.core.network.model.NetworkWrite
import com.gifwarno.rozklad.core.network.model.WriteKind
import com.gifwarno.rozklad.core.network.model.WriteResult
import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.providers.Google
import io.github.jan.supabase.auth.providers.builtin.Email
import io.github.jan.supabase.exceptions.HttpRequestException
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.postgrest.from
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.query.Columns
import io.github.jan.supabase.postgrest.query.Order
import io.ktor.client.plugins.HttpRequestTimeoutException
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.content.TextContent
import io.ktor.http.isSuccess
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

@Singleton
internal class SupabaseNetworkDataSource @Inject constructor(private val client: SupabaseClient) : RozkladNetworkDataSource {
    override val authState: Flow<NetworkAuthState> = authStates(
        statuses = client.auth.sessionStatus,
        storedUser = ::storedUser,
        userOf = { it.user?.toNetwork() },
    )

    /** Сесія, збережена на пристрої (поки Supabase її ще не підняв або не зміг оновити токен). */
    private suspend fun storedUser(): NetworkUser? = try {
        client.auth.sessionManager.loadSessionOrNull()?.user?.toNetwork()
    } catch (e: CancellationException) {
        throw e
    } catch (@Suppress("TooGenericExceptionCaught") e: Exception) {
        null
    }

    private fun io.github.jan.supabase.auth.user.UserInfo.toNetwork() = NetworkUser(
        id = id,
        email = email.orEmpty(),
        fullName = userMetadata?.get("full_name")?.jsonPrimitive?.content.orEmpty(),
    )

    override suspend fun signIn(email: String, password: String) {
        client.auth.signInWith(Email) {
            this.email = email
            this.password = password
        }
    }

    override suspend fun signUp(email: String, password: String): Boolean {
        refuseLeaked(password)
        val user = client.auth.signUpWith(Email, redirectUrl = EMAIL_CONFIRM_REDIRECT) {
            this.email = email
            this.password = password
        }
        // Якщо сесії немає — Supabase чекає підтвердження пошти.
        return user != null && client.auth.currentSessionOrNull() == null
    }

    /** Лист «Забули пароль?» без PKCE — чому, див. [Recover]. Збій мережі — HttpRequestException («Немає інтернету»). */
    override suspend fun resetPassword(email: String) {
        val res = client.httpClient.post(Recover.url(BuildConfig.SUPABASE_URL, EMAIL_CONFIRM_REDIRECT)) {
            setBody(TextContent(Recover.body(email), ContentType.Application.Json))
        }
        if (!res.status.isSuccess()) throw IllegalStateException(Recover.error(res.status.value, res.bodyAsText()))
    }

    override suspend fun changePassword(password: String) {
        refuseLeaked(password)
        client.auth.updateUser { this.password = password }
    }

    override suspend fun signOut() {
        client.auth.signOut()
    }

    override suspend fun signInWithGoogle() {
        client.auth.signInWith(Google) {
            // Дати вибрати акаунт Google, а не входити мовчки в останній.
            queryParams["prompt"] = "select_account"
        }
    }

    override suspend fun completeOAuth(callbackUri: String) {
        val query = OAuthCallback.parse(callbackUri)
        query.error?.let { throw IllegalStateException(it) }
        val code = query.code ?: throw IllegalStateException("Google не повернув код входу")
        client.auth.exchangeCodeForSession(code)
    }

    override suspend fun deleteAccount() {
        requireSession()
        client.postgrest.rpc("school_delete_account")
        // Користувача на сервері вже немає — /logout відповів би помилкою, тож чистимо сесію лише локально.
        client.auth.clearSession()
    }

    override suspend fun registerPushToken(token: String, alerts: Boolean) {
        requireSession()
        client.postgrest.rpc(
            "school_register_fcm",
            buildJsonObject {
                put("p_token", token)
                put("p_alerts", alerts)
            },
        )
    }

    /**
     * Відв'язка пристрою під час виходу. Лише зі справжньою сесією: без токена RLS мовчки видалить 0 рядків.
     * Чекаємо недовго — інакше «Вийти» без інтернету висіло б. Сам токен на телефоні відкликає PushManager
     * (FirebaseMessaging.unregister), тож рядок, що лишився, сервер прибере сам за першої ж відмови FCM.
     */
    override suspend fun unregisterPushToken(token: String) {
        if (!awaitSignedIn(client.auth.sessionStatus, UNREGISTER_WAIT)) throw NoSessionException()
        client.from("school_fcm_tokens").delete { filter { eq("token", token) } }
    }

    override suspend fun membership(userId: String): NetworkMembership? = authed {
        client.from("school_members")
            .select(Columns.list("family_id", "role")) {
                filter { eq("user_id", userId) }
                // Якщо сімей кілька — завжди та сама (як у вебі), а не випадкова.
                order("family_id", Order.ASCENDING)
                limit(1)
            }
            .decodeList<NetworkMembership>()
            .firstOrNull()
    }

    override suspend fun createFamily(familyName: String, parentName: String) {
        requireSession()
        client.postgrest.rpc(
            "school_create_family",
            buildJsonObject {
                put("p_name", familyName)
                put("p_parent_name", parentName)
            },
        )
    }

    override suspend fun joinFamily(code: String, name: String) {
        requireSession()
        // Невірний код сервер повертає як null, а не винятком: так він рахує невдалі спроби (ліміт — 10 на годину).
        val familyId = client.postgrest.rpc(
            "school_join_family",
            buildJsonObject {
                put("p_code", code)
                put("p_name", name)
            },
        ).decodeAsOrNull<String>()
        checkNotNull(familyId) { "Невірний код" }
    }

    override suspend fun parentCode(familyId: String): String? = authed {
        client.postgrest.rpc("school_parent_code", buildJsonObject { put("fid", familyId) }).decodeAsOrNull<String>()
    }

    override suspend fun rotateInviteCode(familyId: String): String = authed {
        client.postgrest.rpc("school_rotate_invite_code", buildJsonObject { put("fid", familyId) }).decodeAs<String>()
    }

    override suspend fun removeMember(familyId: String, userId: String) {
        requireSession()
        // RLS мовчки пропускає чужі видалення (0 рядків) — перевіряємо, що рядок справді зник.
        val removed = client.from("school_members").delete {
            select(Columns.list("user_id"))
            filter {
                eq("family_id", familyId)
                eq("user_id", userId)
            }
        }.decodeList<JsonObject>()
        check(removed.isNotEmpty()) { "Прибрати учасника можуть лише батьки" }
    }

    override suspend fun snapshot(familyId: String): NetworkSnapshot = authed { snapshotOf(familyId) }

    private suspend fun snapshotOf(familyId: String): NetworkSnapshot = coroutineScope {
        val family = async {
            client.from("school_families").select(Columns.list("id", "name", "invite_code", "rates", "alert_uid")) {
                filter { eq("id", familyId) }
            }.decodeSingle<NetworkFamily>()
        }
        val members = async {
            client.from("school_members").select(
                Columns.list("user_id", "role", "name", "goal_title", "goal_amount", "avatar", "theme"),
            ) { filter { eq("family_id", familyId) } }.decodeList<NetworkMember>()
        }
        // Оцінки й журнал — усі, без обрізання: з них рахується баланс «до виплати» (Rewards.totals).
        // Сторінками, бо сервер віддає не більше ~1000 рядків за запит; id — для однозначного порядку.
        val grades = async {
            allPages { from, to ->
                client.from("school_grades").select(
                    Columns.list("id", "child_id", "subject", "grade", "date", "status", "amount", "created_at"),
                ) {
                    filter { eq("family_id", familyId) }
                    order("date", Order.DESCENDING)
                    order("id", Order.ASCENDING)
                    range(from, to)
                }.decodeList<NetworkGrade>()
            }
        }
        val ledger = async {
            allPages { from, to ->
                client.from("school_ledger").select(
                    Columns.list("id", "child_id", "kind", "amount", "note", "date", "created_at", "src"),
                ) {
                    filter { eq("family_id", familyId) }
                    order("date", Order.DESCENDING)
                    order("id", Order.ASCENDING)
                    range(from, to)
                }.decodeList<NetworkLedger>()
            }
        }
        val challenges = async {
            allPages { from, to ->
                client.from("school_challenges").select(
                    Columns.list("id", "child_id", "title", "subject", "min_grade", "need", "reward", "start_date", "end_date"),
                ) {
                    filter { eq("family_id", familyId) }
                    order("id", Order.ASCENDING)
                    range(from, to)
                }.decodeList<NetworkChallenge>()
            }
        }
        val homework = async {
            allPages { from, to ->
                client.from("school_homework").select(Columns.list("id", "child_id", "subject", "due", "text", "done", "created_by")) {
                    filter { eq("family_id", familyId) }
                    order("due", Order.ASCENDING)
                    order("id", Order.ASCENDING)
                    range(from, to)
                }.decodeList<NetworkHomework>()
            }
        }
        val timetables = async {
            client.from("school_timetables").select(Columns.list("child_id", "bells", "week", "holidays", "activities", "updated_at")) {
                filter { eq("family_id", familyId) }
            }.decodeList<NetworkTimetable>()
        }
        val familyRow = family.await()
        NetworkSnapshot(
            family = familyRow,
            members = members.await(),
            grades = grades.await(),
            ledger = ledger.await(),
            challenges = challenges.await(),
            homework = homework.await(),
            timetables = timetables.await(),
            alert = familyRow.alertUid?.let { alertOf(it) },
        )
    }

    /** Запит до даних лише зі справжньою сесією, а не з публічним ключем — див. [awaitSignedIn]. */
    private suspend fun requireSession() {
        if (!awaitSignedIn(client.auth.sessionStatus, SESSION_WAIT)) throw NoSessionException()
    }

    private suspend fun <T> authed(block: suspend () -> T): T {
        requireSession()
        return block()
    }

    /** Усі рядки запиту, сторінка за сторінкою, доки сторінка не виявиться неповною. */
    private suspend fun <T> allPages(load: suspend (from: Long, to: Long) -> List<T>): List<T> {
        val out = mutableListOf<T>()
        var from = 0L
        while (true) {
            val page = load(from, from + PAGE - 1)
            out += page
            if (page.size < PAGE) return out
            from += PAGE
        }
    }

    override suspend fun alertLocations(oblastUid: Int?): List<NetworkAlertLocation> = authed {
        client.from("school_alert_locations").select(Columns.list("uid", "name", "kind", "oblast_uid", "raion_uid")) {
            filter {
                if (oblastUid == null) isIn("kind", listOf("oblast", "city")) else eq("oblast_uid", oblastUid)
            }
            order("name", Order.ASCENDING)
        }.decodeList<NetworkAlertLocation>()
    }

    override suspend fun setAlertRegion(familyId: String, uid: Int?) {
        requireSession()
        // RLS мовчки пропускає чужі оновлення (0 рядків) — перевіряємо, що зміна справді відбулась.
        val changed = client.from("school_families").update(buildJsonObject { put("alert_uid", uid) }) {
            select(Columns.list("id"))
            filter { eq("id", familyId) }
        }.decodeList<JsonObject>()
        check(changed.isNotEmpty()) { "Змінити місце можуть лише батьки" }
    }

    override suspend fun alert(uid: Int): NetworkAlert? = authed { alertOf(uid) }

    override suspend fun quizRound(n: Int): List<NetworkQuizQuestion> = authed {
        client.postgrest.rpc("school_quiz_round", buildJsonObject { put("n", n) }).decodeList<NetworkQuizQuestion>()
    }

    override suspend fun quizAnswer(id: Int, answer: String): NetworkQuizAnswer = authed {
        client.postgrest.rpc(
            "school_quiz_answer",
            buildJsonObject {
                put("p_id", id)
                put("p_answer", answer)
            },
        ).decodeAs<NetworkQuizAnswer>()
    }

    override suspend fun quizToday(childId: String): List<NetworkQuizToday> = authed {
        client.postgrest.rpc("school_quiz_today", buildJsonObject { put("p_child", childId) }).decodeList<NetworkQuizToday>()
    }

    override suspend fun factsNext(seen: List<Int>, n: Int): List<NetworkFact> = authed {
        client.postgrest.rpc(
            "school_facts_next",
            buildJsonObject {
                put("p_seen", JsonArray(seen.map { JsonPrimitive(it) }))
                put("n", n)
            },
        ).decodeList<NetworkFact>()
    }

    private suspend fun alertOf(uid: Int): NetworkAlert? = coroutineScope {
        val location = async {
            client.from("school_alert_locations").select(Columns.list("uid", "name", "kind", "oblast_uid", "raion_uid")) {
                filter { eq("uid", uid) }
            }.decodeSingleOrNull<NetworkAlertLocation>()
        }
        val state = async {
            client.from("school_alert_state").select(Columns.list("uid", "status", "since", "checked_at")) {
                filter { eq("uid", uid) }
            }.decodeSingleOrNull<NetworkAlertState>()
        }
        location.await()?.let { NetworkAlert(it, state.await()) }
    }

    override suspend fun write(op: NetworkWrite): WriteResult = try {
        // Без сесії UPDATE «не зачепив би рядків» і зміну відкинуло б назавжди — краще почекати й повторити.
        requireSession()
        val table = client.from(op.table)
        when (op.kind) {
            WriteKind.INSERT -> {
                table.upsert(op.body) {
                    onConflict = op.key
                    ignoreDuplicates = true
                }
                WriteResult.Ok
            }

            WriteKind.UPSERT -> saveVersioned(op)

            // RLS і видалений рядок дають «0 рядків» без помилки — інакше показали б «збережено», а зміни немає.
            WriteKind.UPDATE -> {
                val changed = table.update(op.body) {
                    select(Columns.list(op.key))
                    filter { eq(op.key, op.rowId) }
                }.decodeList<JsonObject>()
                if (changed.isEmpty()) WriteResult.Rejected(NOT_APPLIED) else WriteResult.Ok
            }

            // Видалення ідемпотентне: рядка вже немає — мета досягнута.
            WriteKind.DELETE -> {
                table.delete { filter { eq(op.key, op.rowId) } }
                WriteResult.Ok
            }
        }
    } catch (e: RestException) {
        // Назавжди відкидаємо лише справжню відмову сервера (права, обмеження, некоректні дані).
        // Збій сервера чи протермінований токен — не привід втратити оцінку, додану офлайн.
        when (writeFailureOf(e.statusCode)) {
            WriteFailure.REJECTED -> WriteResult.Rejected(e.description ?: e.error)

            WriteFailure.TRANSIENT -> WriteResult.Retry

            WriteFailure.AUTH -> {
                // Офлайн довше за годину → токен доступу протермінований. Оновлюємо й пробуємо знову.
                val _ = runCatching { client.auth.refreshCurrentSession() } // не вдалося — наступна спроба покаже
                WriteResult.Retry
            }
        }
    } catch (_: HttpRequestException) {
        WriteResult.Retry
    } catch (_: HttpRequestTimeoutException) {
        WriteResult.Retry
    } catch (_: IOException) {
        WriteResult.Retry
    }

    /**
     * Збереження цілого рядка (розклад) з перевіркою версії, щоб офлайн-зміна з телефона не затерла
     * свіжіші правки з сайту чи іншого телефона. Див. опис [WriteKind].
     */
    private suspend fun saveVersioned(op: NetworkWrite): WriteResult {
        val table = client.from(op.table)
        val base = op.body[VERSION] ?: run {
            table.upsert(op.body) { onConflict = op.key }
            return WriteResult.Ok
        }
        val body = JsonObject(op.body - VERSION)
        val rows = try {
            if (base is JsonNull) {
                table.insert(body) { select(Columns.list(VERSION)) }.decodeList<JsonObject>()
            } else {
                table.update(body) {
                    select(Columns.list(VERSION))
                    filter {
                        eq(op.key, op.rowId)
                        eq(VERSION, base.jsonPrimitive.content)
                    }
                }.decodeList<JsonObject>()
            }
        } catch (e: RestException) {
            // 409 — рядок уже створили на іншому пристрої.
            if (e.statusCode == HTTP_CONFLICT) return WriteResult.Rejected(CONFLICT)
            throw e
        }
        val version = rows.firstOrNull()?.get(VERSION)?.jsonPrimitive?.contentOrNull ?: return WriteResult.Rejected(CONFLICT)
        return WriteResult.Saved(version)
    }

    private companion object {
        /** Скільки чекати, поки Supabase підніме сесію зі сховища чи оновить токен (повільна мережа). */
        val SESSION_WAIT = 20.seconds

        /** Під час виходу довго не чекаємо сесії — людина вже натиснула «Вийти». */
        val UNREGISTER_WAIT = 3.seconds

        const val VERSION = "updated_at"
        const val HTTP_CONFLICT = 409

        /** Розклад змінили деінде, поки ця зміна чекала в черзі. */
        const val CONFLICT = "розклад уже змінили на іншому пристрої — відкрий його ще раз і внеси зміну знову"

        /** Розмір сторінки: PostgREST у Supabase віддає не більше 1000 рядків за запит. */
        const val PAGE = 1000L

        /** UPDATE не зачепив жодного рядка: запис видалили на іншому пристрої або бракує прав. */
        const val NOT_APPLIED = "запис уже видалено або змінити його можуть лише батьки"

        /**
         * Посилання з листів відкриваються у веб-версії: підтвердження пошти (далі вхід у застосунку)
         * і «Забули пароль?» (сайт просить новий пароль, з ним входять у застосунку).
         */
        const val EMAIL_CONFIRM_REDIRECT = "https://sudak666.github.io/Timetable/"
    }
}

/** Новий пароль, що вже витікав в інтернет, не відправляємо (без мережі перевірку пропускаємо — пароль приймає сервер). */
private fun refuseLeaked(password: String) {
    if (LeakedPasswords.isLeaked(password) == true) throw LeakedPasswordException()
}

/** Сесії ще немає (не піднялась зі сховища, офлайн не оновився токен) — тимчасово, як і відсутність мережі. */
internal class NoSessionException : IOException("Немає звʼязку з сервером — вхід ще не підтверджено")
