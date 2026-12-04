import type {FeedSport} from './slate.ts';

// Full-game player market and box-score vocabulary from https://prop-line.com/docs.
export const projectionStats: Record<FeedSport, Record<string, string>> = {
  NFL: {
    player_pass_yds:'passing_yards', player_pass_tds:'passing_tds',
    player_pass_interceptions:'interceptions', player_pass_completions:'passing_completions',
    player_pass_attempts:'passing_attempts', player_longest_completion:'longest_completion',
    player_rush_yds:'rushing_yards', player_rush_tds:'rushing_tds',
    player_rush_attempts:'rushing_attempts', player_rush_longest:'longest_rush',
    player_reception_yds:'receiving_yards', player_receptions:'receptions',
    player_reception_tds:'receiving_tds', player_reception_longest:'longest_reception',
    player_pass_rush_yds:'pass_rush_yds', player_rush_reception_yds:'rush_reception_yds',
    player_sacks:'sacks', player_field_goals_made:'field_goals_made',
    player_extra_points_made:'extra_points_made', player_kicking_points:'kicking_points',
    player_fumbles_lost:'fumbles_lost',
  },
  NBA: {
    player_points:'points', player_rebounds:'rebounds', player_assists:'assists', player_threes:'threes',
    player_steals:'steals', player_blocks:'blocks', player_turnovers:'turnovers',
    player_points_rebounds:'points_rebounds',player_points_assists:'points_assists',
    player_rebounds_assists:'rebounds_assists',player_blocks_steals:'blocks_steals',
    player_points_rebounds_assists:'points_rebounds_assists',
  },
  MLB: {
    batter_hits:'hits', batter_total_bases:'total_bases', batter_home_runs:'home_runs',
    pitcher_strikeouts:'strikeouts', pitcher_earned_runs:'earned_runs',
    pitcher_hits_allowed:'hits_allowed', pitcher_outs:'outs', batter_rbis:'rbis',
    batter_stolen_bases:'stolen_bases', batter_walks:'walks', batter_singles:'singles',
    batter_doubles:'doubles', batter_runs:'runs',
  },
  MMA: {player_significant_strikes:'significant_strikes',player_takedowns:'takedowns'},
};

export const researchMarkets: Record<FeedSport, readonly string[]> = {
  NFL: ['player_anytime_td','player_1st_td','player_2plus_td','player_3plus_td','player_last_td',
    'player_solo_tackles','player_tackles_assists','player_assists','player_defensive_interceptions'],
  NBA: ['player_fantasy_score','player_field_goals_made','player_field_goals_attempted',
    'player_threes_attempted','player_twos_made','player_twos_attempted','player_free_throws_made',
    'player_free_throws_attempted','player_offensive_rebounds','player_defensive_rebounds',
    'player_double_double','player_first_basket','player_first_field_goal'],
  MLB: ['pitcher_walks','batter_1plus_hits','batter_2plus_hits','batter_3plus_hits','batter_4plus_hits',
    'batter_2plus_home_runs','batter_1plus_rbis','batter_2plus_rbis','batter_3plus_rbis'],
  MMA: ['total_rounds','fight_distance','round_betting','fight_outcome','method_and_round'],
};
